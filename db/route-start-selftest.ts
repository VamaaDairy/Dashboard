/**
 * Self-test of a route's own start and fixed stop order (db/155, src/lib/dispatch): a route with a start (Raipur
 * Office: House of Gaia) plans, makes and shows its trips from there, the outlets with a stop number first in that
 * order and the rest by road after them; a route without one still starts at the plant. Local database only; removes
 * what it makes.
 *
 *   DATABASE_URL=postgres://localhost:5432/costing_erp npx tsx db/route-start-selftest.ts
 */
import { config } from "dotenv";
config({ path: ".env.local" });
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local database only.");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require("node:module"); const p = require.resolve("server-only");
require.cache[p] = new m.Module(p); require.cache[p].loaded = true; require.cache[p].exports = {};
let failures = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failures++; };

(async () => {
  const { one, query, pool } = await import("@/lib/db");
  const { createTrip, getTrip, previewTripRoad, routeRoadPlan, routesOnMap, plant, trackingOf } = await import("@/lib/dispatch");
  const tag = String(Date.now()).slice(-6);
  const made = { firms: [] as string[], orders: [] as string[], parties: [] as number[], routes: [] as number[], trips: [] as number[] };
  const start = { name: `Selftest office ${tag}`, lat: 21.2558427, lng: 81.6459396 };
  try {
    const ch = (await one<{ uid: string }>(`select uid from fp_channel order by level nulls last limit 1`))!;
    const route = (await one<{ id: number }>(`insert into route_order_route (name, sort, start_name, start_lat, start_lng) values ($1, 999, $2, $3, $4) returning id`, [`Selftest office round ${tag}`, start.name, start.lat, start.lng]))!.id;
    made.routes.push(route);
    const plain = (await one<{ id: number }>(`insert into route_order_route (name, sort) values ($1, 999) returning id`, [`Selftest plant round ${tag}`]))!.id;
    made.routes.push(plain);
    // four outlets: A stop 2, B stop 1, C and D by road (C nearer the office than D)
    const outlets = [
      { k: "A", stop: 2, lat: 21.2581, lng: 81.6467, route },
      { k: "B", stop: 1, lat: 21.2424, lng: 81.6332, route },
      { k: "C", stop: null, lat: 21.2530, lng: 81.6506, route },
      { k: "D", stop: null, lat: 21.3089, lng: 81.6364, route },
      { k: "E", stop: null, lat: 21.2290, lng: 81.6826, route: plain },
    ];
    const uid: Record<string, string> = {};
    for (const o of outlets) {
      const f = (await one<{ uid: string }>(
        `insert into fp_firm (name, firm_code, country_code, active, parents, sales_report_mapping, channel_uid, latitude, longitude)
         values ($1, $2, 91, 1, '', '', $3, $4, $5) returning uid`, [`Selftest Stop ${o.k} ${tag}`, `ST${o.k}${tag}`, ch.uid, o.lat, o.lng]))!.uid;
      made.firms.push(f);
      made.parties.push((await one<{ id: number }>(`insert into route_order_party (name, route_id, firm_uid, stop_no) values ($1, $2, $3, $4) returning id`, [`Selftest Stop ${o.k} ${tag}`, o.route, f, o.stop]))!.id);
      const b = (await one<{ uid: string }>(
        `insert into fp_booking_order (order_uid, order_type, booking_time, total_item, week_of_month, total_quantity, total_cost, dealer_cost, status, from_firm_uid, app_kind, delivery_date)
         values (gen_random_uuid(), 'PRIMARY', now(), 1, 1, 10, 800, 800, 'Confirmed', $1, 'distributor', '2099-01-01') returning uid`, [f]))!.uid;
      made.orders.push(b); uid[o.k] = b;
      await query(`insert into route_order_sent (order_uid, delivery_date, lot, sent_by) values ($1, '2099-01-01', 1, 'Selftest')`, [b]);
    }
    const names = (us: string[]) => us.map((u) => Object.keys(uid).find((k) => uid[k] === u)).join("");

    const pre = await previewTripRoad([uid.D, uid.C, uid.A, uid.B]);
    check(names(pre?.order ?? []) === "BACD", `the plan keeps the stop numbers, then the road from the office (${names(pre?.order ?? [])})`);
    check(pre?.path[0]?.[0] === start.lng && pre?.path[0]?.[1] === start.lat, "the planned road starts at the route's own start");

    const t = await createTrip({ date: "2099-01-01", routeId: route, routeName: "Selftest office round", orderUids: [uid.D, uid.C, uid.A, uid.B], transporterId: null, vehicleNo: null, notes: null }, "Selftest");
    if (t.ok) made.trips.push(t.id);
    const trip = t.ok ? await getTrip(t.id) : null;
    check(names(trip?.stops.map((s) => s.orderUid) ?? []) === "BACD", `the trip is made in that order (${names(trip?.stops.map((s) => s.orderUid) ?? [])})`);
    check(trip?.origin.name === start.name && trip.origin.lat === start.lat, "the trip sets out from the route's start, not the plant");
    const tr = (await trackingOf([uid.A])).get(uid.A);
    check(tr?.from.name === start.name, "the buyer's tracking shows the route's start");

    const t2 = await createTrip({ date: "2099-01-01", routeId: plain, routeName: "Selftest plant round", orderUids: [uid.E], transporterId: null, vehicleNo: null, notes: null }, "Selftest");
    if (t2.ok) made.trips.push(t2.id);
    const trip2 = t2.ok ? await getTrip(t2.id) : null;
    check(!!trip2 && trip2.origin.lat === plant().lat, "a route with no start still sets out from the plant");

    const map = (await routesOnMap()).find((r) => r.id === route);
    check(map?.customers.map((c) => c.name.split(" ")[2]).join("") === "BACD", `the route map lists the stops in order (${map?.customers.map((c) => c.name.split(" ")[2]).join("")})`);
    const rp = await routeRoadPlan(route);
    check(rp?.plan.path[0]?.[0] === start.lng, "the route's road on the map starts at its start");

    // no stop numbers: all by road from the office (C nearest)
    await query(`update route_order_party set stop_no = null where id = any($1::int[])`, [made.parties]);
    const pre2 = await previewTripRoad([uid.D, uid.A, uid.B, uid.C]);
    check((pre2?.order ?? []).length === 4 && pre2!.order[pre2!.order.length - 1] === uid.D, `with no stop numbers the farthest (Birgaon side) goes last (${names(pre2?.order ?? [])})`);
  } finally {
    if (made.trips.length) await query(`delete from dist_trip where id = any($1::int[])`, [made.trips]);
    if (made.orders.length) {
      await query(`delete from route_order_sent where order_uid = any($1::uuid[])`, [made.orders]);
      await query(`delete from dist_order_event where order_uid = any($1::uuid[])`, [made.orders]);
      await query(`delete from fp_booking_order where uid = any($1::uuid[])`, [made.orders]);
    }
    if (made.parties.length) await query(`delete from route_order_party where id = any($1::int[])`, [made.parties]);
    if (made.routes.length) await query(`delete from route_order_route where id = any($1::int[])`, [made.routes]);
    if (made.firms.length) await query(`delete from fp_firm where uid = any($1::uuid[])`, [made.firms]);
    await pool.end();
  }
  console.log(failures ? `route start selftest: ${failures} failed` : "route start selftest: all passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
