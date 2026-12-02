/**
 * Self-test of MIS sending a delivery day to Logistics (src/lib/route-orders/handover.ts, db/139): pending orders block
 * the send; a sent order can no longer be edited, reopened, changed on the sheet or cancelled, nor from the apps' paths;
 * a late order goes in the next lot; the sheets see the sent flag; Dispatch only takes sent orders. Local database only;
 * removes what it makes.
 *
 *   DATABASE_URL=postgres://localhost:5432/costing_erp npx tsx db/handover-selftest.ts
 */
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local database only.");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require("node:module"); const p = require.resolve("server-only");
require.cache[p] = new m.Module(p); require.cache[p].loaded = true; require.cache[p].exports = {};
let failures = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failures++; };

(async () => {
  const { one, query, pool } = await import("@/lib/db");
  const { dayHandover, sendDay, SENT_NOTE } = await import("@/lib/route-orders/handover");
  const { confirmOrders, reopenOrder, cancelOrder, editOrder, setLineFromSheet } = await import("@/lib/orders/direct");
  const { decideOrder } = await import("@/lib/orders/primary");
  const { dayLines } = await import("@/lib/route-orders/data");
  const { dispatchOrders, createTrip } = await import("@/lib/dispatch");

  const tag = String(Date.now()).slice(-6);
  // a day nobody else has orders on
  const day = `2099-0${1 + (Number(tag) % 9)}-${String(1 + (Number(tag) % 28)).padStart(2, "0")}`;
  const who = { name: "Selftest MIS", kind: "office" as const };
  const made = { firm: null as string | null, firm2: null as string | null, product: null as string | null, orders: [] as string[], channel: null as string | null, trips: [] as number[],
    rider: null as number | null, route: null as number | null, party: null as number | null };
  try {
    let ch = await one<{ uid: string }>(`select uid from fp_channel where upper(channel_code) = 'DB'`);
    if (!ch) { ch = (await one<{ uid: string }>(`insert into fp_channel (channel, channel_code, auto_accept, level) values ('SELFTEST DB', 'DB', 0, 3) returning uid`))!; made.channel = ch.uid; }
    made.firm = (await one<{ uid: string }>(
      `insert into fp_firm (name, firm_code, country_code, active, parents, sales_report_mapping, channel_uid) values ($1, $2, 91, 1, '', '', $3) returning uid`,
      [`Selftest Handover ${tag}`, `HO${tag}`, ch.uid],
    ))!.uid;
    const sku = `8${tag}`;
    made.product = (await one<{ uid: string }>(
      `insert into fp_product (sku_code, sku_name, mrp, dp, active, category, model_number, brand, sub_category, model_name, variant, tax_configuration_uid)
       select $1, 'Selftest Dahi', 100, 80, 1, 'Dahi', model_number, brand, sub_category, model_name, variant, tax_configuration_uid from fp_product limit 1 returning uid`, [sku],
    ))!.uid;
    const order = async (status: string, firm = made.firm) => {
      const uid = (await one<{ uid: string }>(
        `insert into fp_booking_order (order_uid, order_type, booking_time, total_item, week_of_month, total_quantity, total_cost, dealer_cost, status, from_firm_uid, app_kind, delivery_date)
         values (gen_random_uuid(), 'PRIMARY', now(), 1, 1, 10, 800, 800, $1, $2, 'distributor', $3::date) returning uid`, [status, firm, day],
      ))!.uid;
      await query(`insert into fp_booking_order_item (mrp, selling_price, quantity, stock, total_cost, booking_order_uid, product_uid) values (100, 80, 10, 0, 800, $1, $2)`, [uid, made.product]);
      made.orders.push(uid);
      return uid;
    };
    const a = await order("Pending"), b = await order("Confirmed"), c = await order("Confirmed");

    let h = await dayHandover(day);
    check(h.pending === 1 && h.waiting === 2 && h.lots.length === 0, `the day before sending: 1 pending, 2 confirmed, nothing sent (${JSON.stringify(h)})`);
    const blocked = await sendDay(day, who.name);
    check(!blocked.ok && /still pending/.test(blocked.error), "a pending order blocks the send");
    check(!(await one(`select 1 from route_order_sent where order_uid = any($1::uuid[])`, [made.orders])), "nothing is sent when it is blocked");

    await confirmOrders([a], who);
    const sent = await sendDay(day, who.name);
    check(sent.ok && sent.lot === 1 && sent.orders === 3, `once confirmed, the day goes as lot 1 with 3 orders (${JSON.stringify(sent)})`);
    h = await dayHandover(day);
    check(h.sent === 3 && h.waiting === 0 && h.pending === 0 && h.lots[0]?.by === who.name, "the day shows as sent, by whom");
    check(!(await sendDay(day, who.name)).ok, "sending again with nothing new does nothing");
    check(!!(await one(`select 1 from master_audit where slug = 'routeOrdersSent' and record_id = $1`, [day])), "the send is in the change log");

    // ---- fixed: nobody changes it
    const fixed = (r: { ok: boolean; error?: string }) => !r.ok && (r.error ?? "").includes(SENT_NOTE);
    check(fixed(await reopenOrder(a, who, "test") as { ok: boolean; error?: string }), "a sent order cannot be reopened");
    check(fixed(await setLineFromSheet(b, sku, 5, who) as { ok: boolean; error?: string }), "a sent order's quantity cannot be changed on the route sheet");
    check(fixed(await setLineFromSheet(b, sku, 0, who) as { ok: boolean; error?: string }), "a sent order's product cannot be taken off");
    check(fixed(await decideOrder(c, "cancel", who.name, "test") as { ok: boolean; error?: string }), "a sent order cannot be cancelled");
    check(!(await cancelOrder(c, who, "test")).ok, "nor cancelled from the order page / the apps");
    check(fixed(await editOrder(c, new Map([[sku, 3]]), who) as { ok: boolean; error?: string }), "nor edited");
    const still = await query<{ status: string; qty: number }>(`select b.status, i.quantity::float as qty from fp_booking_order b join fp_booking_order_item i on i.booking_order_uid = b.uid where b.uid = any($1::uuid[])`, [[a, b, c]]);
    check(still.every((x) => x.status === "Confirmed" && x.qty === 10), "the sent orders are untouched");

    // ---- a late order: waits for MIS, goes in lot 2
    const late = await order("Pending");
    h = await dayHandover(day);
    check(h.pending === 1 && h.sent === 3, "an order placed after sending waits with MIS");
    await confirmOrders([late], who);
    const lot2 = await sendDay(day, who.name);
    check(lot2.ok && lot2.lot === 2 && lot2.orders === 1, "the late order goes as lot 2");

    const lines = await dayLines(day);
    check(lines.length === 4 && lines.every((l) => l.sent), "the sheets see every line as sent");

    // ---- Dispatch takes only sent orders
    const unsent = await order("Confirmed");
    const list = await dispatchOrders(day);
    check(list.length === 4 && !list.some((o) => o.uid === unsent), "Dispatch lists the 4 sent orders, not the unsent one");
    const t1 = await createTrip({ date: day, routeId: null, routeName: "Selftest", orderUids: [unsent], transporterId: null, vehicleNo: null, notes: null }, who.name);
    check(!t1.ok && /not been sent/.test(t1.ok ? "" : t1.error), "a trip cannot take an unsent order");
    const t2 = await createTrip({ date: day, routeId: null, routeName: "Selftest", orderUids: [a, b], transporterId: null, vehicleNo: null, notes: null }, who.name);
    check(t2.ok, `a trip takes sent orders${t2.ok ? "" : ` (${t2.error})`}`);
    if (t2.ok) made.trips.push(t2.id);

    // ---- a route with a Delivery app login gets its trip when MIS sends
    made.rider = (await one<{ id: number }>(`insert into shop_rider (name, phone, pin_hash, kind) values ('Selftest Truck', $1, 'x', 'transporter') returning id`, [`70${tag}99`]))!.id;
    made.route = (await one<{ id: number }>(`insert into route_order_route (name, sort, rider_id) values ($1, 999, $2) returning id`, [`Selftest Route ${tag}`, made.rider]))!.id;
    made.firm2 = (await one<{ uid: string }>(
      `insert into fp_firm (name, firm_code, country_code, active, parents, sales_report_mapping, channel_uid) values ($1, $2, 91, 1, '', '', $3) returning uid`,
      [`Selftest Route Shop ${tag}`, `HR${tag}`, ch.uid],
    ))!.uid;
    made.party = (await one<{ id: number }>(`insert into route_order_party (name, route_id, channel, firm_uid) values ($1, $2, 'GT', $3) returning id`, [`Selftest Route Shop ${tag}`, made.route, made.firm2]))!.id;
    const r1 = await order("Confirmed", made.firm2), r2 = await order("Confirmed", made.firm2);
    const s3 = await sendDay(day, who.name);
    const mine = s3.ok ? s3.trips.find((t) => t.route === `Selftest Route ${tag}`) : undefined;
    check(!!mine && mine.stops === 2 && !mine.joined, `sending makes the route's trip with its 2 orders (${JSON.stringify(s3)})`);
    check(s3.ok && s3.manual.includes("No route"), "the order with no route's login is left for Dispatch");
    if (mine) made.trips.push(mine.tripId);
    const trip = mine ? await one<{ transporter: number; status: string; route: number }>(`select transporter_id as transporter, status, route_id as route from dist_trip where id = $1`, [mine.tripId]) : null;
    check(trip?.transporter === made.rider && trip?.status === "planned" && trip?.route === made.route, "the trip goes to the route's Delivery app login");
    const stops = mine ? await query<{ uid: string }>(`select order_uid as uid from dist_trip_stop where trip_id = $1`, [mine.tripId]) : [];
    check(stops.length === 2 && [r1, r2].every((u) => stops.some((x) => x.uid === u)), "both orders are its stops");
    const r3 = await order("Confirmed", made.firm2);
    const s4 = await sendDay(day, who.name);
    const again = s4.ok ? s4.trips.find((t) => t.route === `Selftest Route ${tag}`) : undefined;
    check(!!again && again.joined && again.tripId === mine?.tripId && again.stops === 3, "a later lot joins the route's trip that has not started");
    check(!!(await one(`select 1 from dist_trip_stop where order_uid = $1 and trip_id = $2`, [r3, mine?.tripId])), "the late order is on it");
  } finally {
    if (made.trips.length) await query(`delete from dist_trip where id = any($1::int[])`, [made.trips]);
    if (made.party) await query(`delete from route_order_party where id = $1`, [made.party]);
    if (made.route) await query(`delete from route_order_route where id = $1`, [made.route]);
    if (made.rider) await query(`delete from shop_rider where id = $1`, [made.rider]);
    if (made.orders.length) {
      await query(`delete from dist_order_event where order_uid = any($1::uuid[])`, [made.orders]);
      await query(`delete from fp_booking_order_item where booking_order_uid = any($1::uuid[])`, [made.orders]);
      await query(`delete from fp_booking_order where uid = any($1::uuid[])`, [made.orders]);
      await query(`delete from master_audit where record_id = any($1::text[]) or (slug = 'routeOrdersSent' and record_id = $2)`, [made.orders, day]);
    }
    if (made.product) await query(`delete from fp_product where uid = $1`, [made.product]);
    if (made.firm) await query(`delete from fp_firm where uid = $1`, [made.firm]);
    if (made.firm2) await query(`delete from fp_firm where uid = $1`, [made.firm2]);
    if (made.channel) await query(`delete from fp_channel where uid = $1`, [made.channel]);
    await pool.end();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
