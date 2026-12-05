import "server-only";
import { one, query, tx } from "@/lib/db";
import type { PoolClient } from "pg";
import { autoTrips, type AutoTrip } from "@/lib/dispatch";
import { tellOrders } from "@/lib/orders/notify";

/**
 * MIS -> Logistics. MIS works the day's orders on the route and demand sheets, then sends the delivery day to
 * Logistics. Every confirmed order of that day is then fixed: nobody can edit, reopen or cancel it (route sheet, order
 * page, apps), and Logistics sees it, read-only, on its own sheets and on Dispatch. Pending orders must be confirmed or
 * cancelled first. Orders that arrive afterwards wait for MIS and go in the next lot when MIS sends again.
 */

const DELIVERY_DAY = `coalesce(b.delivery_date, (b.booking_time at time zone 'Asia/Kolkata')::date + 1)`;
/** The same orders the route sheet shows for a delivery day: trade orders, cancelled ones aside. */
const DAY_ORDERS = `(b.app_kind is not null or b.order_type = 'PRIMARY') and ${DELIVERY_DAY} = $1::date and lower(b.status) not in ('cancelled', 'rejected')`;

export const SENT_NOTE = "MIS has sent it to Logistics, so it is fixed and can no longer be changed or cancelled.";

export interface SentLot { lot: number; at: string; by: string; orders: number }
export interface DayHandover {
  lots: SentLot[];
  sent: number;
  /** confirmed orders not sent yet */
  waiting: number;
  /** still pending: they must be confirmed or cancelled before the day can be sent */
  pending: number;
}

export async function dayHandover(date: string): Promise<DayHandover> {
  const [lots, left] = await Promise.all([
    query<SentLot>(
      `select lot, to_char(max(sent_at) at time zone 'Asia/Kolkata', 'DD Mon, HH12:MI am') as at, max(sent_by) as by, count(*)::int as orders
         from route_order_sent s join fp_booking_order b on b.uid = s.order_uid
        where s.delivery_date = $1::date and lower(b.status) not in ('cancelled', 'rejected')
        group by lot order by lot`,
      [date],
    ),
    one<{ waiting: number; pending: number }>(
      `select count(*) filter (where lower(b.status) = 'confirmed')::int as waiting,
              count(*) filter (where lower(b.status) <> 'confirmed')::int as pending
         from fp_booking_order b
        where ${DAY_ORDERS} and not exists (select 1 from route_order_sent s where s.order_uid = b.uid)`,
      [date],
    ),
  ]);
  return { lots, sent: lots.reduce((s, l) => s + l.orders, 0), waiting: left?.waiting ?? 0, pending: left?.pending ?? 0 };
}

export type SendResult =
  | { ok: true; lot: number; orders: number; trips: AutoTrip[]; manual: string[]; tripErrors: string[] }
  | { ok: false; error: string };

/**
 * Sends the day's confirmed, not yet sent orders to Logistics as the next lot; then each route with a Delivery app login
 * gets its trip (autoTrips). A trip that cannot be made does not undo the send: it is reported, for Dispatch to plan.
 */
export async function sendDay(date: string, who: string): Promise<SendResult> {
  const r = await sendLot(date, who);
  if (!r.ok) return r;
  // each order is now fixed: its buyer and sales officer hear it is being packed for its day
  const day = new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
  await tellOrders(r.uids, (o) => ({ title: `Order ${o.orderId} is being packed`, body: `Gaia is packing it for delivery on ${day}. It can no longer be changed.` }));
  const t = await autoTrips(date, r.uids, who).catch((e) => ({ trips: [] as AutoTrip[], manual: [] as string[], errors: [e instanceof Error ? e.message : String(e)] }));
  return { ok: true, lot: r.lot, orders: r.uids.length, trips: t.trips, manual: t.manual, tripErrors: t.errors };
}

async function sendLot(date: string, who: string): Promise<{ ok: true; lot: number; uids: string[] } | { ok: false; error: string }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: "Pick a delivery date." };
  return tx(async (c) => {
    // one send per day at a time
    await c.query(`select pg_advisory_xact_lock(hashtext('route_order_sent:' || $1))`, [date]);
    const left = await c.query<{ uid: string; order_id: number; status: string }>(
      `select b.uid, b.order_id, b.status from fp_booking_order b
        where ${DAY_ORDERS} and not exists (select 1 from route_order_sent s where s.order_uid = b.uid)
        order by b.order_id for update of b`,
      [date],
    );
    const pending = left.rows.filter((o) => o.status.toLowerCase() !== "confirmed");
    if (pending.length) {
      const ids = pending.slice(0, 8).map((o) => `#${o.order_id}`).join(", ");
      return { ok: false, error: `${pending.length} order${pending.length === 1 ? " is" : "s are"} still pending (${ids}${pending.length > 8 ? " ..." : ""}). Confirm or cancel ${pending.length === 1 ? "it" : "them"} first.` };
    }
    if (!left.rows.length) return { ok: false, error: "Nothing new to send for this day." };
    const lot = Number((await c.query<{ n: number }>(`select coalesce(max(lot), 0) + 1 as n from route_order_sent where delivery_date = $1::date`, [date])).rows[0].n);
    const uids = left.rows.map((o) => o.uid);
    await c.query(
      `insert into route_order_sent (order_uid, delivery_date, lot, sent_by) select u, $2::date, $3, $4 from unnest($1::uuid[]) u`,
      [uids, date, lot, who],
    );
    await c.query(
      `insert into master_audit (actor, slug, record_id, action, summary, before, after) values ($1, 'routeOrdersSent', $2, 'update', $3, null, $4)`,
      [who, date, `Sent ${uids.length} order${uids.length === 1 ? "" : "s"} for ${date} to Logistics (lot ${lot})`, JSON.stringify({ lot, orders: left.rows.map((o) => o.order_id) })],
    );
    return { ok: true as const, lot, uids };
  });
}

/** Whether an order has been sent to Logistics (and so is fixed). */
export async function isSent(uid: string, c?: PoolClient): Promise<boolean> {
  const sql = `select 1 from route_order_sent where order_uid = $1`;
  if (c) return (await c.query(sql, [uid])).rows.length > 0;
  return !!(await one(sql, [uid]));
}
