import "server-only";
import { one, query } from "@/lib/db";
import { notify } from "@/lib/push";
import { packState, paidTill, projectDays, type PlanSub } from "./packs";
import { addDays, todayIST } from "./subscriptions";

/**
 * Subscriptions paid from the Gaia wallet (db/161, shop_customer.sub_pay = 'wallet'), the other way besides UPI
 * Autopay packs (packs.ts). Each day's order takes its amount from the wallet when it is made (generateOrders); with
 * too little in the wallet that day's order is not made, and it starts again by itself after a recharge.
 *
 * How long the balance lasts is projected the same way the orders will be made (packs.projectDays: per-day changes,
 * out of stock, delivery fee, today's prices). Before it runs out the customer gets up to four pushes:
 * 7, 3 and 1 days before, and on the day. Autopay customers get the same reminders before their paid deliveries end.
 */

export type PayBy = "autopay" | "wallet";

/** How far ahead the wallet projection looks. */
const AHEAD_DAYS = 120;
/** Days before running out that a reminder goes; 0 = on the day. */
export const REMIND_STEPS = [7, 3, 1, 0];

const r2 = (n: number) => Math.round(n * 100) / 100;

export async function payByOf(customerId: number): Promise<PayBy> {
  return (await one<{ sub_pay: PayBy }>(`select sub_pay from shop_customer where id = $1`, [customerId]))?.sub_pay ?? "autopay";
}

/** Of [ids], the customers whose subscriptions are paid from the wallet. */
export async function walletPayers(ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const rows = await query<{ id: number }>(`select id from shop_customer where sub_pay = 'wallet' and id = any($1)`, [ids]);
  return new Set(rows.map((r) => r.id));
}

export interface WalletPlan {
  balance: number;
  /** coming deliveries the balance pays for (orders already made are paid and not counted) */
  deliveriesLeft: number;
  /** the last day with a delivery that is paid for, or null */
  paidTill: string | null;
  /** the first delivery the balance does not cover: recharge before it. null when nothing is planned. */
  runsOutOn: string | null;
  /** what that delivery costs */
  nextAmount: number | null;
}

/** How far the wallet goes with the customer's subscriptions as they are (plus [extra], a plan not saved yet). */
export async function walletPlan(customerId: number, extra: PlanSub[] = []): Promise<WalletPlan> {
  const [c, made] = await Promise.all([
    one<{ balance: number }>(`select wallet_balance::float8 as balance from shop_customer where id = $1`, [customerId]),
    one<{ day: string | null }>(
      `select to_char(max(subscription_day), 'YYYY-MM-DD') as day from shop_order
        where customer_id = $1 and subscription_day >= $2 and status <> 'cancelled'`,
      [customerId, todayIST()],
    ),
  ]);
  const balance = c?.balance ?? 0;
  const days = await projectDays(customerId, 0, { unit: "days", len: AHEAD_DAYS }, extra);
  let left = balance, k = 0;
  while (k < days.length && days[k].value <= left + 0.001) {
    left = r2(left - days[k].value);
    k++;
  }
  return {
    balance,
    deliveriesLeft: k,
    paidTill: k > 0 ? days[k - 1].day : made?.day ?? null,
    runsOutOn: k < days.length ? days[k].day : null,
    nextAmount: k < days.length ? days[k].value : null,
  };
}

/** For the app: how the customer's subscriptions are paid and how long that lasts. */
export async function subscriptionPayView(customerId: number) {
  const payBy = await payByOf(customerId);
  const active = await one<{ n: number }>(`select count(*)::int as n from shop_subscription where customer_id = $1 and status = 'active'`, [customerId]);
  if (payBy === "wallet") return { payBy, active: (active?.n ?? 0) > 0, wallet: await walletPlan(customerId), pack: null };
  const st = await packState(customerId);
  const renews = !!(await one(`select 1 from shop_subscription where customer_id = $1 and status = 'active' and renew`, [customerId]));
  return {
    payBy,
    active: (active?.n ?? 0) > 0,
    wallet: null,
    pack: st.paidDays > 0 || st.open || st.lastUnpaid
      ? { deliveriesLeft: st.daysLeft, paidTill: await paidTill(customerId, st), renews, unpaid: st.lastUnpaid }
      : null,
  };
}

// ---------------------------------------------------------------- reminders

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
const rupees = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const between = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** The step due when [daysTo] days are left: the nearest of 7, 3, 1, 0 at or above it (null: too early). */
export function stepFor(daysTo: number): number | null {
  const due = REMIND_STEPS.filter((s) => daysTo <= s);
  return due.length ? Math.min(...due) : null;
}

/** Sends a reminder once: false when this step for this date was sent already. */
async function once(customerId: number, kind: "wallet" | "pack", endsOn: string, step: number): Promise<boolean> {
  const r = await query(
    `insert into shop_wallet_reminder (customer_id, kind, ends_on, step) values ($1, $2, $3, $4) on conflict do nothing returning step`,
    [customerId, kind, endsOn, step],
  );
  return r.length > 0;
}

/**
 * The "recharge soon" pushes. Runs with the background jobs but works only from 9 AM to 8 PM (India), so nobody is
 * woken up; each step is sent once per run-out date, and only the latest one due (no burst of old ones).
 */
export async function runReminders(now = new Date()): Promise<{ sent: number }> {
  const hour = Number(now.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hour12: false }));
  if (hour < 9 || hour >= 20) return { sent: 0 };
  const today = todayIST();
  let sent = 0;
  const customers = await query<{ id: number; sub_pay: PayBy }>(
    `select c.id, c.sub_pay from shop_customer c
      where exists (select 1 from shop_subscription s where s.customer_id = c.id and s.status = 'active')`,
  );
  for (const c of customers) {
    if (c.sub_pay === "wallet") {
      const p = await walletPlan(c.id);
      if (!p.runsOutOn) continue;
      const step = stepFor(between(today, p.runsOutOn));
      if (step == null || !(await once(c.id, "wallet", p.runsOutOn, step))) continue;
      const body = step === 0 || !p.paidTill
        ? `Not enough in your Gaia wallet for the delivery on ${day(p.runsOutOn)} (${rupees(p.nextAmount ?? 0)}). Recharge and your deliveries carry on.`
        : `${rupees(p.balance)} left in your Gaia wallet - enough till ${day(p.paidTill)}. Recharge before ${day(p.runsOutOn)} to keep your deliveries coming.`;
      await notify("customer", c.id, { title: step === 0 ? "Recharge your Gaia wallet" : "Your wallet is running low", body, data: { type: "wallet", step: String(step) } });
      sent++;
    } else {
      const st = await packState(c.id);
      if (st.daysLeft <= 0) continue;
      const till = await paidTill(c.id, st);
      if (!till) continue;
      // the reminder counts to the day after the last paid delivery: that is when the next pack must be paid
      const ends = addDays(till, 1);
      const step = stepFor(between(today, ends));
      if (step == null || !(await once(c.id, "pack", ends, step))) continue;
      const renews = !!(await one(`select 1 from shop_subscription where customer_id = $1 and status = 'active' and renew`, [c.id]));
      const body = !renews
        ? `Your subscription ends after the delivery on ${day(till)}.`
        : st.lastUnpaid
          ? `Your paid deliveries run till ${day(till)}. Autopay could not renew - open the app to pay and keep them coming.`
          : `Your paid deliveries run till ${day(till)}. UPI Autopay renews your plan before then.`;
      await notify("customer", c.id, { title: renews ? "Your plan renews soon" : "Your subscription is ending", body, data: { type: "wallet", step: String(step) } });
      sent++;
    }
  }
  return { sent };
}
