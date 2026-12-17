import "server-only";
import type { PoolClient } from "pg";
import { one, query, tx } from "@/lib/db";

/**
 * The Gaia wallet (db/146). Every movement is one shop_wallet_txn row and shop_customer.wallet_balance is moved in the
 * same transaction, with the customer row locked, so the balance always equals the sum of the rows. Paying an order
 * never takes the balance below zero; an opening balance carried over from the old system may be negative (owed).
 */

export type WalletKind = "opening" | "order" | "order_refund" | "complaint_refund" | "adjust" | "topup" | "referral";

export interface WalletTxn {
  id: number; amount: number; balanceAfter: number; kind: WalletKind; orderId: number | null; orderNo: string | null;
  complaintId: string | null; complaintNo: string | null; note: string | null; byName: string | null; at: Date;
}

export const WALLET_LABEL: Record<WalletKind, string> = {
  opening: "Opening balance", order: "Paid for an order", order_refund: "Order cancelled - money back",
  complaint_refund: "Complaint refund", adjust: "Adjusted by Gaia",
  topup: "Money added", referral: "Refer & Earn",
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export class WalletError extends Error {}

/**
 * Moves money in (amount > 0) or out (amount < 0) of a customer's wallet inside the caller's transaction and returns
 * the new balance. A debit for an order fails with WalletError when the balance is not enough.
 */
export async function walletPost(
  c: PoolClient, customerId: number, amount: number, kind: WalletKind,
  o: { orderId?: number | null; complaintId?: string | null; topupId?: number | null; referralId?: number | null; note?: string | null; by?: string | null } = {},
): Promise<number> {
  const amt = r2(amount);
  if (!Number.isFinite(amt) || amt === 0) throw new WalletError("The amount must not be zero.");
  const cur = (await c.query<{ bal: string }>(`select wallet_balance as bal from shop_customer where id = $1 for update`, [customerId])).rows[0];
  if (!cur) throw new WalletError("Customer not found.");
  const before = Number(cur.bal);
  const after = r2(before + amt);
  if (kind === "order" && after < 0) {
    throw new WalletError(`Not enough in your Gaia wallet. You have ₹${before.toLocaleString("en-IN")} and this order is ₹${(-amt).toLocaleString("en-IN")}.`);
  }
  await c.query(
    `insert into shop_wallet_txn (customer_id, amount, balance_after, kind, order_id, complaint_id, note, by_name, topup_id, referral_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [customerId, amt, after, kind, o.orderId ?? null, o.complaintId ?? null, o.note ?? null, o.by ?? null, o.topupId ?? null, o.referralId ?? null],
  );
  await c.query(`update shop_customer set wallet_balance = $2 where id = $1`, [customerId, after]);
  return after;
}

export async function walletOf(customerId: number, limit = 100): Promise<{ balance: number; txns: WalletTxn[] }> {
  const [b, txns] = await Promise.all([
    one<{ balance: number }>(`select wallet_balance::float8 as balance from shop_customer where id = $1`, [customerId]),
    query<WalletTxn>(
      `select t.id, t.amount::float8 as amount, t.balance_after::float8 as "balanceAfter", t.kind, t.order_id as "orderId", o.order_no as "orderNo",
              t.complaint_id as "complaintId", c.complaint_no as "complaintNo", t.note, t.by_name as "byName", t.created_at as at
         from shop_wallet_txn t left join shop_order o on o.id = t.order_id left join cn_complaint c on c.id = t.complaint_id
        where t.customer_id = $1 order by t.created_at desc, t.id desc limit $2`,
      [customerId, limit],
    ),
  ]);
  return { balance: b?.balance ?? 0, txns };
}

/** What the app shows: the balance and the latest entries. */
export async function walletJson(customerId: number) {
  const w = await walletOf(customerId, 100);
  return {
    balance: w.balance,
    entries: w.txns.map((t) => ({
      id: t.id, amount: t.amount, balanceAfter: t.balanceAfter, kind: t.kind, label: WALLET_LABEL[t.kind],
      orderNo: t.orderNo, complaintNo: t.complaintNo, note: t.kind === "adjust" || t.kind === "opening" || t.kind === "referral" ? t.note : null,
      at: new Date(t.at).toISOString(),
    })),
  };
}

/**
 * A wallet-paid order was cancelled: the money goes back once (a second call does nothing) and the order is marked
 * refunded. Returns the amount put back, or 0.
 */
export async function refundOrderToWallet(orderId: number, by: string | null): Promise<number> {
  return tx(async (c) => {
    const o = (await c.query<{ customer_id: number | null; total: string; payment_method: string; payment_status: string; order_no: string }>(
      `select customer_id, total, payment_method, payment_status, order_no from shop_order where id = $1 for update`, [orderId],
    )).rows[0];
    if (!o || o.payment_method !== "wallet" || o.payment_status !== "paid" || !o.customer_id) return 0;
    const paid = (await c.query<{ amt: string }>(`select -amount as amt from shop_wallet_txn where order_id = $1 and kind = 'order'`, [orderId])).rows[0];
    if (!paid) return 0;
    const done = (await c.query(`select 1 from shop_wallet_txn where order_id = $1 and kind = 'order_refund'`, [orderId])).rows[0];
    if (done) return 0;
    const amt = Number(paid.amt);
    await walletPost(c, o.customer_id, amt, "order_refund", { orderId, note: `Order ${o.order_no} cancelled`, by });
    await c.query(`update shop_order set payment_status = 'refunded', updated_at = now() where id = $1`, [orderId]);
    return amt;
  });
}

/** The office adds (amount > 0) or deducts (amount < 0) money, with a reason. Deducting can take the balance below zero. */
export async function adjustWallet(customerId: number, amount: number, reason: string, by: string): Promise<{ ok: true; balance: number } | { ok: false; error: string }> {
  const why = reason.trim();
  if (why.length < 3) return { ok: false, error: "Write the reason for the change." };
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 1_000_000) return { ok: false, error: "Enter an amount (use minus to deduct)." };
  try {
    const balance = await tx((c) => walletPost(c, customerId, amount, "adjust", { note: why.slice(0, 300), by }));
    return { ok: true, balance };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not change the wallet." };
  }
}
