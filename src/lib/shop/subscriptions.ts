import "server-only";
import { deliversOn, packState, paidTill, periodOf, prepaidCustomers, raisePack, refreshPack } from "./packs";
import { query, tx } from "@/lib/db";
import { notifyOrderStatus, notifySubscription } from "@/lib/push";
import { listProductsForDisplay, pricesFor } from "./catalog";
import { deliveryRule } from "./orders";
import { deliveryFor } from "./pricing";
import { settleWalletOrder, walletPost, WalletError } from "./wallet";
import { walletPayers } from "./wallet-subs";
import type { ShopProduct } from "./catalog";

/**
 * Subscriptions: a product delivered on a schedule. The plan (frequency, quantity) says what a
 * normal day looks like; shop_subscription_day overrides single days (0 = skip). The evening before
 * a day, generateOrders(day) turns everything due into one ordinary order per customer.
 *
 * Days are India dates as 'YYYY-MM-DD' strings throughout.
 *
 * Out of stock: a subscription whose product is switched off or hidden in Product Master (D2C) is held - no
 * orders, no days on the calendar - and picks up again by itself the day the product is back on sale. Its own
 * status (active / paused) is left alone, so a customer's own pause is never undone by a restock.
 */

/** Name and photo of every D2C product, on sale or not: an out-of-stock product still needs its name on a subscription. */
async function displayInfo(): Promise<Map<string, { name: string; image: string | null }>> {
  return new Map((await listProductsForDisplay()).map((p) => [p.sku, { name: p.name, image: p.image }]));
}

export const FREQUENCIES = ["daily", "alternate", "weekdays", "every_n", "skip_n"] as const;
export type Frequency = (typeof FREQUENCIES)[number];

/** Changes for tomorrow are allowed until this hour (India time) today. */
export const CUTOFF_HOUR = 21;
const MAX_QTY = 20;

export interface Subscription {
  id: number;
  customer_id: number;
  sku_code: string;
  qty: number;
  frequency: Frequency;
  weekdays: number[] | null;
  every_n: number | null;
  start_date: string;
  end_date: string | null;
  status: "active" | "paused" | "cancelled";
  name: string;
  phone: string;
  address: string;
  pincode: string | null;
  lat: number | null;
  lng: number | null;
  /** false once a customer paying by packs cancelled it: it runs to its last paid day, then ends */
  renew: boolean;
  /** that last paid day (the customer's delivery-day number) */
  ends_after_day: number | null;
  /** the customer's delivery instructions */
  notes: string | null;
}

const SUB_COLS = `id, customer_id, sku_code, qty, frequency, weekdays, every_n,
  to_char(start_date, 'YYYY-MM-DD') as start_date, to_char(end_date, 'YYYY-MM-DD') as end_date,
  status, name, phone, address, pincode, lat, lng, renew, ends_after_day, notes`;

// ---- dates (India) ----

const ist = () => new Date(Date.now() + 5.5 * 3600_000);
export const todayIST = () => ist().toISOString().slice(0, 10);
const hourIST = () => ist().getUTCHours();
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
/** ISO weekday: 1 = Monday ... 7 = Sunday. */
const isoDow = (day: string) => ((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/** The first day that can still be changed: tomorrow until 9 PM, the day after once it's past. */
export const firstEditableDay = () => addDays(todayIST(), hourIST() < CUTOFF_HOUR ? 1 : 2);
export const canChange = (day: string) => day >= firstEditableDay();

/** Is this subscription due on [day] by its plan (before any per-day change)? */
export function planned(s: Pick<Subscription, "frequency" | "weekdays" | "every_n" | "start_date" | "end_date" | "status">, day: string): boolean {
  if (s.status !== "active" || day < s.start_date || (s.end_date && day > s.end_date)) return false;
  const since = daysBetween(s.start_date, day);
  switch (s.frequency) {
    case "daily":
      return true;
    case "alternate":
      return since % 2 === 0;
    case "every_n":
      return since % (s.every_n ?? 1) === 0;
    case "skip_n": // every day except every Nth one (the Nth, 2Nth, ... day from the start)
      return (since + 1) % (s.every_n ?? 1) !== 0;
    case "weekdays":
      return (s.weekdays ?? []).includes(isoDow(day));
  }
}

// ---- input ----

export interface PlanInput {
  sku: string;
  qty: number;
  frequency: Frequency;
  weekdays: number[] | null;
  everyN: number | null;
  startDate: string;
  endDate: string | null;
}

/** Checks a plan from the app; returns the clean plan or the message to show. */
export function parsePlan(b: Record<string, unknown>, partial = false): { ok: true; plan: Partial<PlanInput> } | { ok: false; error: string } {
  const plan: Partial<PlanInput> = {};
  if (!partial || b.sku !== undefined) {
    if (typeof b.sku !== "string" || !b.sku) return { ok: false, error: "Choose a product." };
    plan.sku = b.sku;
  }
  if (!partial || b.qty !== undefined) {
    const q = Number(b.qty);
    if (!Number.isInteger(q) || q < 1 || q > MAX_QTY) return { ok: false, error: `Quantity must be 1 to ${MAX_QTY}.` };
    plan.qty = q;
  }
  if (!partial || b.frequency !== undefined) {
    if (!FREQUENCIES.includes(b.frequency as Frequency)) return { ok: false, error: "Choose how often." };
    plan.frequency = b.frequency as Frequency;
    plan.weekdays = null;
    plan.everyN = null;
    if (plan.frequency === "weekdays") {
      const w = Array.isArray(b.weekdays) ? [...new Set(b.weekdays.map(Number))].filter((x) => Number.isInteger(x) && x >= 1 && x <= 7).sort() : [];
      if (!w.length) return { ok: false, error: "Pick at least one day of the week." };
      plan.weekdays = w;
    }
    if (plan.frequency === "every_n" || plan.frequency === "skip_n") {
      const n = Number(b.everyN);
      if (!Number.isInteger(n) || n < 2 || n > 30) return { ok: false, error: "Every N days must be 2 to 30." };
      plan.everyN = n;
    }
  }
  if (!partial || b.startDate !== undefined) {
    if (!isDay(b.startDate)) return { ok: false, error: "Choose a start date." };
    if (!canChange(b.startDate)) return { ok: false, error: `The earliest start is ${firstEditableDay()} (changes close at 9 PM the day before).` };
    plan.startDate = b.startDate;
  }
  if (b.endDate !== undefined) {
    if (b.endDate !== null && !isDay(b.endDate)) return { ok: false, error: "That end date is not valid." };
    plan.endDate = (b.endDate as string | null) ?? null;
  }
  return { ok: true, plan };
}

// ---- reading ----

export interface CalendarItem { subscriptionId: number; sku: string; name: string; image: string | null; qty: number; planQty: number; changed: boolean }
export interface CalendarDay {
  day: string;
  items: CalendarItem[];
  /** planned: as the plan says; changed: a day edited by the customer; skipped: nothing that day;
   *  ordered: already turned into an order (see orderNo / orderStatus). */
  state: "planned" | "changed" | "skipped" | "ordered" | "none";
  editable: boolean;
  orderNo?: string;
  orderStatus?: string;
  accessKey?: string;
}

/** The customer's subscriptions and a day-by-day calendar from [from] for [count] days. */
export async function customerCalendar(customerId: number, from: string, count: number) {
  const subs = await query<Subscription>(`select ${SUB_COLS} from shop_subscription where customer_id = $1 and status <> 'cancelled' order by id`, [customerId]);
  const to = addDays(from, count - 1);
  const overrides = await query<{ subscription_id: number; day: string; qty: number }>(
    `select d.subscription_id, to_char(d.day, 'YYYY-MM-DD') as day, d.qty from shop_subscription_day d
      join shop_subscription s on s.id = d.subscription_id
     where s.customer_id = $1 and d.day between $2 and $3`,
    [customerId, from, to],
  );
  const orders = await query<{ day: string; order_no: string; status: string; access_key: string }>(
    `select to_char(subscription_day, 'YYYY-MM-DD') as day, order_no, status, access_key from shop_order
      where customer_id = $1 and subscription_day between $2 and $3`,
    [customerId, from, to],
  );
  const products = await pricesFor([...new Set(subs.map((s) => s.sku_code))]);
  const shown = subs.some((s) => !products.has(s.sku_code)) ? await displayInfo() : new Map<string, { name: string; image: string | null }>();
  const over = new Map(overrides.map((o) => [`${o.subscription_id}|${o.day}`, o.qty]));
  const ordered = new Map(orders.map((o) => [o.day, o]));

  const days: CalendarDay[] = [];
  for (let i = 0; i < count; i++) {
    const day = addDays(from, i);
    const items: CalendarItem[] = [];
    let anyPlanned = false, anyChanged = false;
    const dayOrder = ordered.get(day);
    for (const s of subs) {
      if (!dayOrder && !products.has(s.sku_code)) continue; // out of stock: held, nothing that day
      const plan = planned(s, day) ? s.qty : 0;
      const o = over.get(`${s.id}|${day}`);
      const qty = s.status === "active" && day >= s.start_date && (!s.end_date || day <= s.end_date) && o !== undefined ? o : plan;
      if (plan > 0) anyPlanned = true;
      if (o !== undefined && o !== plan && s.status === "active") anyChanged = true;
      if (qty > 0 || plan > 0) {
        const p = products.get(s.sku_code);
        items.push({ subscriptionId: s.id, sku: s.sku_code, name: p?.name ?? s.sku_code, image: p?.image ?? null, qty, planQty: plan, changed: o !== undefined && o !== plan });
      }
    }
    const o = dayOrder;
    const total = items.reduce((n, it) => n + it.qty, 0);
    days.push({
      day,
      items,
      state: o ? "ordered" : total > 0 ? (anyChanged ? "changed" : "planned") : anyPlanned || anyChanged ? "skipped" : "none",
      editable: !o && canChange(day),
      ...(o ? { orderNo: o.order_no, orderStatus: o.status, accessKey: o.access_key } : {}),
    });
  }

  // paying by packs: how many paid deliveries are left, until when, and whether one is on its way
  const st = await packState(customerId);
  const pack = st.paidDays > 0 || st.open || st.lastUnpaid
    ? { daysLeft: st.daysLeft, paidDays: st.paidDays, usedDays: st.usedDays, balance: Math.max(0, st.balance), paidTill: await paidTill(customerId, st), open: st.open ? { status: st.open.status, amount: st.open.amount, days: st.open.days } : null, unpaid: st.lastUnpaid, period: await periodOf(customerId) }
    : null;

  const away = await query<{ day: string }>(
    `select to_char(day, 'YYYY-MM-DD') as day from shop_vacation_day where customer_id = $1 and day >= $2 order by day`, [customerId, todayIST()]);
  const last = subs[subs.length - 1];

  return {
    /** coming days the customer is away (Vacation, or a whole day skipped) */
    vacationDays: away.map((v) => v.day),
    /** where the subscription deliveries go, and what the rider is asked to do */
    deliverTo: last ? { address: last.address, pincode: last.pincode, notes: subs.map((x) => x.notes).filter(Boolean).pop() ?? null } : null,
    today: todayIST(),
    firstEditableDay: firstEditableDay(),
    pack,
    cutoffHour: CUTOFF_HOUR,
    subscriptions: subs.map((s) => {
      const p = products.get(s.sku_code);
      const d = shown.get(s.sku_code);
      return {
        id: s.id, sku: s.sku_code, name: p?.name ?? d?.name ?? s.sku_code, image: p?.image ?? d?.image ?? null, price: p?.price ?? null, size: p?.size ?? null,
        qty: s.qty, frequency: s.frequency, weekdays: s.weekdays ?? [], everyN: s.every_n, startDate: s.start_date, endDate: s.end_date, status: s.status,
        /** false: cancelled while paid days were left - delivered until they are used, never renewed */
        renews: s.renew,
        /** The product is out of stock: no deliveries until it is back on sale (then they start again by themselves). */
        outOfStock: !p,
      };
    }),
    days,
  };
}

// ---- changing ----

export async function createSubscription(
  customerId: number,
  plan: PlanInput,
  to: { name: string; phone: string; address: string; pincode: string | null; lat: number | null; lng: number | null; notes?: string | null },
  /** false: its first payment is still to be made - the customer is told once it is paid, not before */
  announce = true,
): Promise<{ ok: true; id: number } | { ok: false; error: string }> {
  if (!(await pricesFor([plan.sku])).has(plan.sku)) return { ok: false, error: "That product is not available." };
  const [row] = await query<{ id: number }>(
    `insert into shop_subscription (customer_id, sku_code, qty, frequency, weekdays, every_n, start_date, end_date, name, phone, address, pincode, lat, lng, notes)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) returning id`,
    [customerId, plan.sku, plan.qty, plan.frequency, plan.weekdays, plan.everyN, plan.startDate, plan.endDate, to.name, to.phone, to.address, to.pincode, to.lat, to.lng, to.notes || null],
  );
  await applyVacation(customerId, row.id);
  if (announce) await notifySubscription(customerId, "created");
  return { ok: true, id: row.id };
}

/**
 * All of a customer's subscriptions come in one delivery a day, so they share one address and one set of instructions:
 * both are changed on every subscription, and on the coming days' orders that are made but not yet with a rider.
 */
export async function setSubscriptionDelivery(
  customerId: number,
  ch: { to?: { address: string; pincode: string | null; lat: number | null; lng: number | null }; notes?: string | null },
): Promise<void> {
  await tx(async (c) => {
    if (ch.to) {
      const v = [customerId, ch.to.address, ch.to.pincode, ch.to.lat, ch.to.lng];
      await c.query(`update shop_subscription set address = $2, pincode = $3, lat = $4, lng = $5, updated_at = now() where customer_id = $1 and status <> 'cancelled'`, v);
      await c.query(
        `update shop_order set address = $2, pincode = $3, lat = $4, lng = $5, updated_at = now()
          where customer_id = $1 and subscription_day is not null and rider_id is null and status in ('placed', 'confirmed')`, v);
    }
    if (ch.notes !== undefined) {
      await c.query(`update shop_subscription set notes = $2, updated_at = now() where customer_id = $1 and status <> 'cancelled'`, [customerId, ch.notes || null]);
      await c.query(
        `update shop_order set notes = $2, updated_at = now()
          where customer_id = $1 and subscription_day is not null and rider_id is null and status in ('placed', 'confirmed')`,
        [customerId, ch.notes || "Subscription delivery"]);
    }
  });
}

export async function updateSubscription(
  customerId: number,
  id: number,
  patch: Partial<PlanInput> & { status?: "active" | "paused" | "cancelled" },
  opts: { immediate?: boolean } = {},
): Promise<boolean> {
  // a customer paying by packs who cancels gets what was paid for: no refund, so the subscription keeps going to its
  // last paid day (or the pack already at the bank) and only the renewal stops. The office's cancel is immediate.
  if (patch.status === "cancelled" && !opts.immediate) {
    const st = await packState(customerId);
    const atBank = st.open && st.open.status !== "pending" ? st.open.days : 0;
    if (st.daysLeft > 0 || atBank > 0) {
      const r = await query(
        `update shop_subscription set renew = false, ends_after_day = $3, updated_at = now() where id = $1 and customer_id = $2 and status <> 'cancelled' returning id`,
        [id, customerId, st.paidDays + atBank],
      );
      if (!r.length) return false;
      if (st.open?.status === "pending") await refreshPack(st.open.id, customerId);
      await notifySubscription(customerId, "ending");
      return true;
    }
  }
  // resuming one that was cancelled that way: it renews again
  if (patch.status === "active") {
    await query(`update shop_subscription set renew = true, ends_after_day = null where id = $1 and customer_id = $2 and status <> 'cancelled' and not renew`, [id, customerId]);
  }
  const sets: string[] = [];
  const vals: unknown[] = [id, customerId];
  const put = (col: string, v: unknown) => {
    vals.push(v);
    sets.push(`${col} = $${vals.length}`);
  };
  if (patch.sku !== undefined) {
    if (!(await pricesFor([patch.sku])).has(patch.sku)) return false;
    put("sku_code", patch.sku);
  }
  if (patch.qty !== undefined) put("qty", patch.qty);
  if (patch.frequency !== undefined) {
    put("frequency", patch.frequency);
    put("weekdays", patch.weekdays ?? null);
    put("every_n", patch.everyN ?? null);
  }
  if (patch.startDate !== undefined) put("start_date", patch.startDate);
  if (patch.endDate !== undefined) put("end_date", patch.endDate);
  if (patch.status !== undefined) put("status", patch.status);
  if (!sets.length) return true;
  const r = await query(`update shop_subscription set ${sets.join(", ")}, updated_at = now() where id = $1 and customer_id = $2 and status <> 'cancelled' returning id`, vals);
  if (r.length > 0 && patch.status === "active") await applyVacation(customerId, id);
  if (r.length > 0 && patch.status) {
    // tomorrow's order may already be made (after the 9 PM cut-off): it follows the pause / resume at once
    await refreshMadeOrders(customerId);
    await notifySubscription(customerId, patch.status === "active" ? "resumed" : patch.status);
  }
  if (r.length > 0) {
    // a pack not yet sent to the bank follows the change (paused, cancelled, more or less milk) - and after a resume a
    // customer whose paid days ran out gets their next one without waiting for the evening run
    const st = await packState(customerId);
    if (st.open?.status === "pending") await refreshPack(st.open.id, customerId);
    else if (patch.status === "active" && !st.open && st.paidDays > 0 && st.daysLeft === 0 && !st.lastUnpaid) await raisePack(customerId);
  }
  return r.length > 0;
}

/** One day differently: [qty] 0 skips it, null goes back to the plan. */
export async function setDay(customerId: number, id: number, day: string, qty: number | null): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isDay(day)) return { ok: false, error: "That date is not valid." };
  if (!canChange(day)) return { ok: false, error: "This day can no longer be changed (changes close at 9 PM the day before)." };
  if (qty !== null && (!Number.isInteger(qty) || qty < 0 || qty > MAX_QTY)) return { ok: false, error: `Quantity must be 0 to ${MAX_QTY}.` };
  const [s] = await query<{ id: number }>(`select id from shop_subscription where id = $1 and customer_id = $2 and status <> 'cancelled'`, [id, customerId]);
  if (!s) return { ok: false, error: "That subscription no longer exists." };
  if (qty === null) await query(`delete from shop_subscription_day where subscription_id = $1 and day = $2`, [id, day]);
  else
    await query(
      `insert into shop_subscription_day (subscription_id, day, qty) values ($1, $2, $3)
       on conflict (subscription_id, day) do update set qty = excluded.qty`,
      [id, day, qty],
    );
  return { ok: true };
}

/** Vacation: skip every subscription from [from] to [to] (inclusive); [skip] false brings the days back. */
export async function setVacation(customerId: number, from: string, to: string, skip: boolean): Promise<{ ok: true; days: number } | { ok: false; error: string }> {
  if (!isDay(from) || !isDay(to) || to < from) return { ok: false, error: "Choose the first and last day of your vacation." };
  if (daysBetween(from, to) > 90) return { ok: false, error: "A vacation can be at most 90 days." };
  const start = from < firstEditableDay() ? firstEditableDay() : from;
  if (start > to) return { ok: false, error: "These days can no longer be changed (changes close at 9 PM the day before)." };
  let n = 0;
  for (let d = start; d <= to; d = addDays(d, 1)) {
    const r = await setWholeDay(customerId, d, skip);
    if (!r.ok) return r;
    n++;
  }
  return { ok: true, days: n };
}

/** Skip (or bring back) everything on one day, for all of the customer's subscriptions. */
export async function setWholeDay(customerId: number, day: string, skip: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isDay(day)) return { ok: false, error: "That date is not valid." };
  if (!canChange(day)) return { ok: false, error: "This day can no longer be changed (changes close at 9 PM the day before)." };
  // paused ones too, so resuming one inside a vacation keeps it skipped
  const subs = await query<{ id: number }>(`select id from shop_subscription where customer_id = $1 and status <> 'cancelled'`, [customerId]);
  if (skip) await query(`insert into shop_vacation_day (customer_id, day) values ($1, $2) on conflict do nothing`, [customerId, day]);
  else await query(`delete from shop_vacation_day where customer_id = $1 and day = $2`, [customerId, day]);
  for (const s of subs) {
    if (skip)
      await query(
        `insert into shop_subscription_day (subscription_id, day, qty) values ($1, $2, 0) on conflict (subscription_id, day) do update set qty = 0`,
        [s.id, day],
      );
    else await query(`delete from shop_subscription_day where subscription_id = $1 and day = $2`, [s.id, day]);
  }
  return { ok: true };
}

/**
 * A subscription started or resumed after the customer set a vacation skips those days too (only days that can
 * still be changed; a day the customer already set differently for this subscription is left as it is).
 */
export async function applyVacation(customerId: number, subscriptionId: number): Promise<void> {
  await query(
    `insert into shop_subscription_day (subscription_id, day, qty)
     select $2, v.day, 0 from shop_vacation_day v where v.customer_id = $1 and v.day >= $3
     on conflict (subscription_id, day) do nothing`,
    [customerId, subscriptionId, firstEditableDay()],
  );
}

// ---- turning a day into orders ----

/**
 * Creates the orders for [day]: one per customer with anything due, priced at today's prices.
 * Safe to run more than once - a customer who already has that day's order is left alone.
 */
export async function generateOrders(day: string): Promise<{ created: number; items: number; skipped: number }> {
  const subs = await query<Subscription>(
    `select ${SUB_COLS} from shop_subscription s
      where status = 'active' and start_date <= $1 and (end_date is null or end_date >= $1)
        and not exists (select 1 from shop_order o where o.customer_id = s.customer_id and o.subscription_day = $1)
      order by customer_id, id`,
    [day],
  );
  if (!subs.length) return { created: 0, items: 0, skipped: 0 };
  const overrides = await query<{ subscription_id: number; qty: number }>(
    `select subscription_id, qty from shop_subscription_day where day = $1 and subscription_id = any($2)`,
    [day, subs.map((s) => s.id)],
  );
  const over = new Map(overrides.map((o) => [o.subscription_id, o.qty]));
  const prices = await pricesFor([...new Set(subs.map((s) => s.sku_code))]);

  const byCustomer = new Map<number, { sub: Subscription; qty: number }[]>();
  let skipped = 0;
  for (const s of subs) {
    const qty = over.get(s.id) ?? (planned(s, day) ? s.qty : 0);
    if (qty <= 0) {
      if (planned(s, day)) skipped++;
      continue;
    }
    if (!prices.has(s.sku_code)) continue; // out of stock (or no longer sold): held until it is back on sale
    byCustomer.set(s.customer_id, [...(byCustomer.get(s.customer_id) ?? []), { sub: s, qty }]);
  }

  // subscriptions are paid by autopay, a period at a time (src/lib/shop/packs.ts): a day's order only while paid
  // days are left, made as 'prepaid' (already paid, nothing at the door). No autopay, no order.
  const prepaid = await prepaidCustomers([...byCustomer.keys()]);
  // ... or from the Gaia wallet, a day at a time: the order is made only when the balance covers it (wallet-subs.ts)
  const fromWallet = await walletPayers([...byCustomer.keys()]);

  let created = 0, items = 0;
  for (const [customerId, all] of byCustomer) {
    if (fromWallet.has(customerId)) {
      // routes are planned the evening before: a recharge late in the day starts from the next day, not today
      if (day === todayIST() && hourIST() >= 6) {
        skipped += all.length;
        continue;
      }
      const made = await walletOrder(customerId, day, all, prices);
      if (made) {
        created++;
        items += made;
      } else skipped += all.length;
      continue;
    }
    if (!prepaid.has(customerId)) {
      skipped += all.length;
      continue;
    }
    const st = await packState(customerId);
    // the day number this order would be; a cancelled subscription only runs to its last paid day
    const lines = st.daysLeft > 0 ? all.filter(({ sub }) => deliversOn(sub, st.usedDays + 1)) : [];
    if (!lines.length) {
      skipped += all.length;
      continue;
    }
    const to = lines[lines.length - 1].sub; // the newest subscription's address
    const rows = lines.map(({ sub, qty }) => {
      const p = prices.get(sub.sku_code)!;
      return { sku: sub.sku_code, name: p.name, image: p.image, qty, unit: p.price, total: Math.round(p.price * qty * 100) / 100 };
    });
    const subtotal = Math.round(rows.reduce((n, r) => n + r.total, 0) * 100) / 100;
    const fee = deliveryFor(subtotal, deliveryRule);
    const made = await tx(async (c) => {
      const o = await c.query(
        `insert into shop_order (name, phone, address, pincode, notes, lat, lng, subtotal, delivery_fee, total, status, customer_id, subscription_day, payment_method, payment_status)
         values ($1, $2, $3, $4, $14, $5, $6, $7, $8, $9, 'confirmed', $10, $11, $12, $13)
         on conflict do nothing returning id`,
        [to.name, to.phone, to.address, to.pincode, to.lat, to.lng, subtotal, fee, subtotal + fee, customerId, day, "prepaid", "paid", orderNote(lines.map((l) => l.sub))],
      );
      if (!o.rows.length) return 0;
      for (const r of rows) {
        await c.query(
          `insert into shop_order_item (order_id, sku_code, name, image_url, qty, unit_price, line_total) values ($1, $2, $3, $4, $5, $6, $7)`,
          [o.rows[0].id, r.sku, r.name, r.image, r.qty, r.unit, r.total],
        );
      }
      return o.rows[0].id as number;
    });
    if (made) {
      await notifyOrderStatus(made, "subscription");
      created++;
      items += rows.reduce((n, r) => n + r.qty, 0);
    }
  }
  return { created, items, skipped };
}

/**
 * A wallet payer's order for [day]: made, and its amount taken from the wallet, in one transaction - or not at all
 * when the balance does not cover it (no delivery that day; the "recharge" reminders have told them). Returns how
 * many items it holds (0: not made).
 */
async function walletOrder(customerId: number, day: string, lines: { sub: Subscription; qty: number }[], prices: Map<string, ShopProduct>): Promise<number> {
  const to = lines[lines.length - 1].sub;
  const rows = lines.map(({ sub, qty }) => {
    const p = prices.get(sub.sku_code)!;
    return { sku: sub.sku_code, name: p.name, image: p.image, qty, unit: p.price, total: Math.round(p.price * qty * 100) / 100 };
  });
  const subtotal = Math.round(rows.reduce((n, r) => n + r.total, 0) * 100) / 100;
  const fee = deliveryFor(subtotal, deliveryRule);
  const total = Math.round((subtotal + fee) * 100) / 100;
  let made: number | null;
  try {
    made = await tx(async (c) => {
      const o = await c.query<{ id: number; order_no: string }>(
        `insert into shop_order (name, phone, address, pincode, notes, lat, lng, subtotal, delivery_fee, total, status, customer_id, subscription_day, payment_method, payment_status)
         values ($1, $2, $3, $4, $13, $5, $6, $7, $8, $9, 'confirmed', $10, $11, 'wallet', $12)
         on conflict do nothing returning id, order_no`,
        [to.name, to.phone, to.address, to.pincode, to.lat, to.lng, subtotal, fee, total, customerId, day, "paid", orderNote(lines.map((l) => l.sub))],
      );
      if (!o.rows.length) return null;
      for (const r of rows) {
        await c.query(
          `insert into shop_order_item (order_id, sku_code, name, image_url, qty, unit_price, line_total) values ($1, $2, $3, $4, $5, $6, $7)`,
          [o.rows[0].id, r.sku, r.name, r.image, r.qty, r.unit, r.total],
        );
      }
      await walletPost(c, customerId, -total, "order", { orderId: o.rows[0].id, note: "Subscription delivery" });
      return o.rows[0].id;
    });
  } catch (e) {
    if (e instanceof WalletError) return 0; // not enough in the wallet: nothing made, nothing taken
    throw e;
  }
  if (!made) return 0;
  await notifyOrderStatus(made, "subscription");
  return rows.reduce((n, r) => n + r.qty, 0);
}

/** What the rider reads on a subscription order: the customer's delivery instructions (the newest given), if any. */
const orderNote = (subs: Pick<Subscription, "notes">[]) => subs.map((s) => s.notes?.trim()).filter(Boolean).pop() ?? "Subscription delivery";

/** Marks a subscription order that was cancelled because its subscriptions were paused (resuming brings it back). */
const PAUSED_NOTE = "Subscription paused";

/**
 * Orders already made for a coming day (after the 9 PM cut-off) but not yet with a rider follow the customer's
 * subscriptions again: pausing or cancelling one takes it out of that order, and the order is cancelled when nothing
 * is left; resuming puts it back. Today's order and anything already with a rider are left alone. Nothing is charged
 * here: UPI Autopay only debits an order once it is delivered.
 */
export async function refreshMadeOrders(customerId: number): Promise<void> {
  const orders = await query<{ id: number; day: string; status: string; payment_method: string }>(
    `select id, to_char(subscription_day, 'YYYY-MM-DD') as day, status, payment_method from shop_order
      where customer_id = $1 and subscription_day > $2 and rider_id is null
        and (status in ('placed', 'confirmed') or (status = 'cancelled' and notes = $3))`,
    [customerId, todayIST(), PAUSED_NOTE],
  );
  if (!orders.length) return;
  const subs = await query<Subscription>(`select ${SUB_COLS} from shop_subscription where customer_id = $1 and status = 'active' order by id`, [customerId]);
  const prices = await pricesFor([...new Set(subs.map((s) => s.sku_code))]);

  for (const o of orders) {
    const due = subs.filter((s) => s.start_date <= o.day && (!s.end_date || s.end_date >= o.day));
    const over = new Map(
      (await query<{ subscription_id: number; qty: number }>(
        `select subscription_id, qty from shop_subscription_day where day = $1 and subscription_id = any($2)`,
        [o.day, due.map((s) => s.id)],
      )).map((x) => [x.subscription_id, x.qty]),
    );
    // the same lines generateOrders would make for that day now
    const rows: { sku: string; name: string; image: string | null; qty: number; unit: number; total: number }[] = [];
    for (const s of due) {
      const qty = over.get(s.id) ?? (planned(s, o.day) ? s.qty : 0);
      const p = prices.get(s.sku_code);
      if (qty <= 0 || !p) continue;
      rows.push({ sku: s.sku_code, name: p.name, image: p.image, qty, unit: p.price, total: Math.round(p.price * qty * 100) / 100 });
    }

    // bringing back a prepaid day uses a paid day again: only if one is left
    if (rows.length && o.status === "cancelled" && o.payment_method === "prepaid" && (await packState(customerId)).daysLeft <= 0) continue;
    if (!rows.length) {
      if (o.status === "cancelled") continue;
      const done = await tx(async (c) => {
        const u = await c.query(`update shop_order set status = 'cancelled', notes = $2, updated_at = now() where id = $1 and status in ('placed', 'confirmed') and rider_id is null returning id`, [o.id, PAUSED_NOTE]);
        // paid from the wallet: the money goes back (resuming takes it again)
        if (u.rows.length && o.payment_method === "wallet") await settleWalletOrder(c, customerId, o.id, 0, PAUSED_NOTE);
        return u.rows.length > 0;
      });
      if (done) await notifyOrderStatus(o.id, "cancelled");
      continue;
    }
    const subtotal = Math.round(rows.reduce((n, r) => n + r.total, 0) * 100) / 100;
    const fee = deliveryFor(subtotal, deliveryRule);
    const back = await tx(async (c) => {
      const u = await c.query(
        `update shop_order set subtotal = $2, delivery_fee = $3, total = $4, updated_at = now(),
                status = case when status = 'cancelled' then 'confirmed' else status end, notes = $6
          where id = $1 and rider_id is null and (status in ('placed', 'confirmed') or (status = 'cancelled' and notes = $5))
          returning id`,
        [o.id, subtotal, fee, subtotal + fee, PAUSED_NOTE, orderNote(due)],
      );
      if (!u.rows.length) return null;
      await c.query(`delete from shop_order_item where order_id = $1`, [o.id]);
      for (const r of rows) {
        await c.query(
          `insert into shop_order_item (order_id, sku_code, name, image_url, qty, unit_price, line_total) values ($1, $2, $3, $4, $5, $6, $7)`,
          [o.id, r.sku, r.name, r.image, r.qty, r.unit, r.total],
        );
      }
      // paid from the wallet: it takes (or gives back) the difference; not enough balance leaves the order as it was
      if (o.payment_method === "wallet") await settleWalletOrder(c, customerId, o.id, subtotal + fee, "Subscription changed");
      return o.status === "cancelled";
    }).catch((e) => {
      if (e instanceof WalletError) return null;
      throw e;
    });
    if (back) await notifyOrderStatus(o.id, "subscription");
  }
}

// ---- for the dashboard ----

/** What [day] holds across all customers, before or after its orders exist. */
export async function daySummary(day: string): Promise<{ customers: number; items: number; skipped: number; ordered: number }> {
  const subs = await query<Subscription>(
    `select ${SUB_COLS} from shop_subscription where status = 'active' and start_date <= $1 and (end_date is null or end_date >= $1)`,
    [day],
  );
  const over = new Map(
    (await query<{ subscription_id: number; qty: number }>(`select subscription_id, qty from shop_subscription_day where day = $1`, [day])).map((o) => [o.subscription_id, o.qty]),
  );
  const onSale = await pricesFor([...new Set(subs.map((s) => s.sku_code))]);
  const who = new Set<number>();
  let items = 0, skipped = 0;
  for (const s of subs) {
    if (!onSale.has(s.sku_code)) continue; // out of stock: held
    const qty = over.get(s.id) ?? (planned(s, day) ? s.qty : 0);
    if (qty > 0) {
      who.add(s.customer_id);
      items += qty;
    } else if (planned(s, day)) skipped++;
  }
  const [o] = await query<{ n: number }>(`select count(*)::int as n from shop_order where subscription_day = $1`, [day]);
  return { customers: who.size, items, skipped, ordered: o.n };
}

export interface SubscriptionRow {
  id: number; customer_id: number; customer: string; phone: string; product: string; qty: number; frequency: Frequency;
  weekdays: number[] | null; every_n: number | null; start_date: string; end_date: string | null; status: string; address: string;
  /** The product is out of stock, so no deliveries until it is back. */
  out_of_stock: boolean;
}

export async function allSubscriptions(): Promise<SubscriptionRow[]> {
  const rows = await query<SubscriptionRow & { sku_code: string }>(
    `select s.id, s.customer_id, c.name as customer, c.phone, s.sku_code, s.sku_code as product, s.qty, s.frequency, s.weekdays, s.every_n,
            to_char(s.start_date, 'YYYY-MM-DD') as start_date, to_char(s.end_date, 'YYYY-MM-DD') as end_date, s.status, s.address
       from shop_subscription s join shop_customer c on c.id = s.customer_id
      where s.status <> 'cancelled'
      order by s.status, c.name, s.id`,
  );
  const onSale = await pricesFor([...new Set(rows.map((r) => r.sku_code))]);
  const names = rows.some((r) => !onSale.has(r.sku_code)) ? await displayInfo() : new Map<string, { name: string }>();
  return rows.map((r) => ({
    ...r,
    product: onSale.get(r.sku_code)?.name ?? names.get(r.sku_code)?.name ?? r.sku_code,
    out_of_stock: !onSale.has(r.sku_code),
  }));
}

const WD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export function frequencyLabel(f: Frequency, weekdays: number[] | null, n: number | null): string {
  switch (f) {
    case "daily": return "Daily";
    case "alternate": return "Alternate days";
    case "weekdays": return (weekdays ?? []).map((d) => WD[d - 1]).join(", ");
    case "every_n": return `Every ${n} days`;
    case "skip_n": return `Daily, not every ${n}th day`;
  }
}
