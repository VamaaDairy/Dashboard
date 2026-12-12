import "server-only";
import { one, query } from "@/lib/db";
import { placeDistOrder } from "@/lib/distributor";
import { editOrder } from "@/lib/orders/direct";
import { addDays, todayIST } from "./subscriptions";

/**
 * The Gaia (D2C) app's orders, put in each evening as one distributor order for our own retail account, "Gaia Dairy
 * Retail App" (firm CGDB00194, Tally ledger "Gaia Fresh Foods ( Mobile App)"; db/157), so the plant sends and bills
 * the stock like any distributor's.
 *
 * From 9:30 PM India time, after the subscription cut-off, the order for tomorrow holds:
 *   - tomorrow's subscription orders (made at the 9 PM cut-off), and
 *   - today's one-time orders,
 * leaving out cancelled ones. It is booked by the account's own distributor login, priced at its price list, notes
 * "Gaia app orders <tomorrow>". Each job round until midnight brings it up to date while it is still pending and not
 * sent to Logistics; one-time orders after midnight go in the next evening's order. D2C_RETAIL_FIRM (a firm code)
 * names another account; D2C_RETAIL_ORDER=off stops it.
 */

const FIRM_CODE = () => (process.env.D2C_RETAIL_FIRM ?? "CGDB00194").trim();
const START_HOUR = 21.5;
export const noteFor = (day: string) => `Gaia app orders ${day}`;

const istHour = (now = new Date()) => {
  const [h, m] = now.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false }).split(":").map(Number);
  return (h % 24) + m / 60;
};

/** sku -> pieces: tomorrow's subscription orders and today's one-time orders, not cancelled. */
export async function appDemand(today: string): Promise<Map<string, number>> {
  const rows = await query<{ sku: string; qty: number }>(
    `select i.sku_code as sku, sum(i.qty)::int as qty
       from shop_order o join shop_order_item i on i.order_id = o.id
      where o.status <> 'cancelled'
        and (o.subscription_day = $2::date
             or (o.subscription_day is null and (o.created_at at time zone 'Asia/Kolkata')::date = $1::date))
      group by 1 having sum(i.qty) > 0`,
    [today, addDays(today, 1)],
  );
  return new Map(rows.map((r) => [r.sku, r.qty]));
}

export interface RetailRun {
  day?: string;
  /** placed | updated | unchanged | nothing | skipped | failed */
  action: string;
  orderId?: number;
  note?: string;
}

/** Puts in (or brings up to date) tomorrow's order. `force` runs it before 9:30 PM (tests, a manual run). */
export async function runRetailOrder(opts: { now?: Date; force?: boolean } = {}): Promise<RetailRun> {
  if (process.env.D2C_RETAIL_ORDER === "off") return { action: "skipped", note: "D2C_RETAIL_ORDER=off" };
  if (!opts.force && istHour(opts.now) < START_HOUR) return { action: "skipped", note: "before 9:30 PM" };
  const today = todayIST();
  const day = addDays(today, 1);

  const firm = await one<{ uid: string; name: string }>(`select uid, name from fp_firm where firm_code = $1 and active = 1`, [FIRM_CODE()]);
  if (!firm) return { day, action: "failed", note: `No active customer ${FIRM_CODE()}.` };

  const wanted = await appDemand(today);
  const was = await one<{ uid: string; order_id: number }>(
    `select uid, order_id from fp_booking_order where from_firm_uid = $1 and app_notes = $2 and lower(status) <> 'cancelled' order by order_id desc limit 1`,
    [firm.uid, noteFor(day)],
  );

  // products the account's price list does not have are left out, and said so
  const left: string[] = [];
  const priceable = async (lines: Map<string, number>) => {
    const { priceDistLines } = await import("@/lib/distributor");
    for (let i = 0; i < 20 && lines.size; i++) {
      const p = await priceDistLines("distributor", firm.uid, lines);
      if (p.ok) return lines;
      const sku = /^(\S+) is not available to order/.exec(p.error)?.[1];
      if (sku && lines.delete(sku)) {
        left.push(sku);
        continue;
      }
      // another refusal (e.g. sold by the box only, in loose pieces): find the lines it is about, one by one
      let dropped = false;
      for (const [s, q] of [...lines]) {
        const one = await priceDistLines("distributor", firm.uid, new Map([[s, q]]));
        if (!one.ok) {
          lines.delete(s);
          left.push(`${s} (${one.error.replace(/\.$/, "")})`);
          dropped = true;
        }
      }
      if (!dropped) throw new Error(p.error);
    }
    return lines;
  };
  const lines = await priceable(new Map(wanted));
  const leftNote = left.length ? ` Left out (not orderable for ${firm.name}): ${left.join(", ")}.` : "";

  if (!was) {
    if (!lines.size) return { day, action: "nothing", note: wanted.size ? `Nothing to order.${leftNote}` : "No app orders." };
    const login = await one<{ id: number; phone: string }>(
      `select id, phone from dist_login where firm_uid = $1 and kind = 'distributor' and active order by id limit 1`,
      [firm.uid],
    );
    if (!login) return { day, action: "failed", note: `${firm.name} has no distributor login to book it.` };
    const r = await placeDistOrder(
      { id: login.id, kind: "distributor", firmUid: firm.uid, staffUid: null, name: firm.name, phone: login.phone },
      { firmUid: firm.uid, lines: [...lines].map(([sku, qty]) => ({ sku, qty })), notes: noteFor(day), deliveryDate: day },
    );
    if (!r.ok) return { day, action: "failed", note: r.error + leftNote };
    return { day, action: "placed", orderId: r.orderId, note: leftNote.trim() || undefined };
  }

  // already placed: follow the app's orders while it can still be changed
  const now = await query<{ sku: string; qty: number }>(
    `select p.sku_code as sku, sum(i.quantity)::int as qty from fp_booking_order_item i join fp_product p on p.uid = i.product_uid
      where i.booking_order_uid = $1 group by 1`,
    [was.uid],
  );
  const same = now.length === lines.size && now.every((l) => lines.get(l.sku) === l.qty);
  if (same) return { day, action: "unchanged", orderId: was.order_id };
  if (!lines.size) return { day, action: "unchanged", orderId: was.order_id, note: "The app's orders were all cancelled; the order was left for the office." };
  const r = await editOrder(was.uid, lines, { name: "Gaia app orders", kind: "office" }, "Updated from the Gaia app's orders", new Map(), { totals: true });
  if (!r.ok) return { day, action: "unchanged", orderId: was.order_id, note: r.error };
  return { day, action: "updated", orderId: was.order_id, note: leftNote.trim() || undefined };
}
