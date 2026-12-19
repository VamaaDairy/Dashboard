import { NextResponse, type NextRequest } from "next/server";
import { fail, readJson, tooMany } from "@/lib/shop/api";
import { customerFromRequest } from "@/lib/shop/customer";
import { activeMandate, MAX_DEBIT, startMandate } from "@/lib/shop/autopay";
import { nextPack, packState, parsePeriod, periodLabel, periodOf, raisePack, refreshPack, setPeriod } from "@/lib/shop/packs";
import { query } from "@/lib/db";
import { deliveryArea } from "@/lib/shop/area";
import { rupees } from "@/lib/shop/pricing";
import { addressOf } from "@/lib/shop/addresses";
import { payByOf, walletPlan, type PayBy } from "@/lib/shop/wallet-subs";
import { createSubscription, customerCalendar, parsePlan, setDay, setSubscriptionDelivery, todayIST, type PlanInput } from "@/lib/shop/subscriptions";

export const dynamic = "force-dynamic";

/** The signed-in customer's subscriptions and calendar. ?from=YYYY-MM-DD (default today) &days=N (default 42, max 120). */
export async function GET(req: NextRequest) {
  const c = await customerFromRequest(req);
  if (!c) return fail(401, "Please sign in again.");
  const sp = req.nextUrl.searchParams;
  const from = /^\d{4}-\d{2}-\d{2}$/.test(sp.get("from") ?? "") ? sp.get("from")! : todayIST();
  const days = Math.min(Math.max(Number(sp.get("days")) || 42, 1), 120);
  return NextResponse.json({ ...(await customerCalendar(c.id, from, days)), payBy: await payByOf(c.id) });
}

/**
 * Start a subscription. Body: { sku, qty, frequency, weekdays?, everyN?, startDate, endDate?,
 * name, phone, address, pincode?, lat?, lng? - or addressId, one of the customer's saved addresses -, notes?, skipDays?: [YYYY-MM-DD],
 * payBy?: "wallet" | "autopay" } - payBy is how all the customer's subscriptions are paid (default: as they are now).
 * From the wallet, it starts only when the balance covers its first delivery (409 with { needed } otherwise).
 */
export async function POST(req: NextRequest) {
  if (tooMany(req, "subscription", 20)) return fail(429, "Too many requests. Please wait a minute.");
  const c = await customerFromRequest(req);
  if (!c) return fail(401, "Please sign in or create an account to subscribe.");
  const b = (await readJson(req)) as Record<string, unknown> | null;
  if (!b) return fail(400, "Send a JSON body.");
  const p = parsePlan(b);
  if (!p.ok) return fail(400, p.error);
  // subscriptions are paid by UPI Autopay, a period at a time (4 weeks, a month, up to a date - body.period
  // { unit, len }, or the customer's last choice). One payment can be at most MAX_DEBIT.
  const plan = { endDate: null, ...p.plan } as PlanInput;
  const payBy: PayBy = b.payBy === "wallet" || b.payBy === "autopay" ? b.payBy : await payByOf(c.id);
  const asSub = {
    id: -1, sku_code: plan.sku, qty: plan.qty, frequency: plan.frequency, weekdays: plan.weekdays, every_n: plan.everyN,
    start_date: plan.startDate, end_date: plan.endDate, status: "active" as const, renew: true, ends_after_day: null,
  };
  if (payBy === "wallet") {
    // moving from autopay: only once no paid deliveries are left (they are used first, nothing is refunded)
    if ((await payByOf(c.id)) === "autopay") {
      const st = await packState(c.id);
      if (st.daysLeft > 0) return fail(409, "Your autopay deliveries are still running. You can pay from the wallet once they are used.");
    }
    const w = await walletPlan(c.id, [asSub]);
    if (w.runsOutOn && w.deliveriesLeft === 0 && !w.paidTill) {
      const needed = Math.max(0, Math.ceil((w.nextAmount ?? 0) - w.balance));
      return NextResponse.json({ error: `Add at least ${rupees(needed)} to your Gaia wallet to start this subscription.`, needed }, { status: 409 });
    }
  }
  const period = b.period === undefined ? null : parsePeriod(b.period);
  if (b.period !== undefined && !period) return fail(400, "Choose how long to pay for: 4 weeks, a month, or a date up to a year ahead.");
  const quote = payBy === "wallet" ? null : await nextPack(c.id, [asSub], undefined, period ?? (await periodOf(c.id)));
  if (quote && quote.amount > MAX_DEBIT) {
    return fail(400, `${periodLabel(period ?? (await periodOf(c.id)))} of deliveries cost ${rupees(quote.amount)}; one payment can be at most ${rupees(MAX_DEBIT)}. Choose a shorter period.`);
  }

  const name = String(b.name ?? c.name ?? "").trim();
  const phone = String(b.phone ?? c.phone ?? "").replace(/\D/g, "").slice(-10);
  // one of the saved addresses: every subscription of this customer is delivered there from now on (one delivery a day)
  const saved = b.addressId ? await addressOf(c.id, Number(b.addressId) || 0) : null;
  if (b.addressId && !saved) return fail(409, "That address no longer exists. Please choose another.");
  const notes = typeof b.notes === "string" ? b.notes.trim().slice(0, 200) : undefined;
  const address = saved?.address ?? String(b.address ?? c.address ?? "").trim();
  if (name.length < 2) return fail(400, "Enter your name.");
  if (!/^[6-9]\d{9}$/.test(phone)) return fail(400, "Enter a valid 10-digit mobile number.");
  if (address.length < 5) return fail(400, "Add the delivery address for your subscription.");
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

  const where = saved ? { pincode: saved.pincode, lat: saved.lat, lng: saved.lng } : {
    pincode: typeof b.pincode === "string" && b.pincode.trim() ? b.pincode.trim() : c.pincode,
    lat: num(b.lat) ?? c.lat, lng: num(b.lng) ?? c.lng,
  };
  // deliveries only in Raipur and a few km around it
  const area = await deliveryArea(where);
  if (!area.ok) return fail(409, area.message);

  if (period) await setPeriod(c.id, period);
  if (payBy === "wallet") {
    await query(`update shop_customer set sub_pay = 'wallet' where id = $1`, [c.id]);
    // a pack still waiting to go to the bank is not wanted any more
    await query(`update shop_charge set status = 'cancelled', failure = 'Paying from the wallet', updated_at = now() where customer_id = $1 and kind = 'pack' and status = 'pending'`, [c.id]);
    const r = await createSubscription(c.id, plan, { name, phone, address, ...where, notes }, true);
    if (!r.ok) return fail(400, r.error);
    await setSubscriptionDelivery(c.id, { ...(saved ? { to: { address, ...where } } : {}), ...(notes ? { notes } : {}) });
    if (Array.isArray(b.skipDays)) for (const d of b.skipDays.slice(0, 120)) if (typeof d === "string") await setDay(c.id, r.id, d, 0);
    return NextResponse.json({ id: r.id, payBy, wallet: await walletPlan(c.id) }, { status: 201 });
  }
  const before = await payByOf(c.id);
  await query(`update shop_customer set sub_pay = 'autopay' where id = $1`, [c.id]);
  // without autopay yet it starts only once its first payment is made: no "started" message before that
  const autopayOn = !!(await activeMandate(c.id));
  const r = await createSubscription(c.id, plan, { name, phone, address, ...where, notes }, autopayOn);
  if (!r.ok) return fail(400, r.error);
  // only once it is really saved: the customer's other subscriptions follow to the same address and instructions
  const settle = () => setSubscriptionDelivery(c.id, { ...(saved ? { to: { address, ...where } } : {}), ...(notes ? { notes } : {}) });
  // days the customer took out while choosing
  if (Array.isArray(b.skipDays)) for (const d of b.skipDays.slice(0, 120)) if (typeof d === "string") await setDay(c.id, r.id, d, 0);
  if (!autopayOn) {
    // no autopay yet: the app opens this page - the customer's UPI app - to approve autopay and pay the first period
    const m = await startMandate(c);
    if (!m.ok) {
      // not saved without its payment - nor the payment it was going to ask for
      await query(`delete from shop_subscription where id = $1`, [r.id]);
      await query(`update shop_customer set sub_pay = $2 where id = $1`, [c.id, before]);
      const open = (await packState(c.id)).open;
      if (open?.status === "pending") await refreshPack(open.id, c.id);
      return fail(m.status, m.error);
    }
    await settle();
    return NextResponse.json({ id: r.id, url: m.url, pack: { status: "pending", amount: m.amount, days: m.days } }, { status: 201 });
  }
  await settle();
  // autopay already on: the next pack (or, with one still waiting to go to the bank, that one priced again)
  const st = await packState(c.id);
  if (st.open?.status === "pending") await refreshPack(st.open.id, c.id);
  const pack = await raisePack(c.id);
  return NextResponse.json(
    { id: r.id, pack: pack ? { status: pack.status, amount: pack.amount, days: pack.days } : null, daysLeft: (await packState(c.id)).daysLeft },
    { status: 201 },
  );
}
