/**
 * Self-test of Dispatch using the Transport master (db/164): a trip for a Delivery app login goes with its
 * transporter's vehicle and driver; a vehicle of another transporter is refused; a typed number that is theirs picks
 * the vehicle; any other number is kept as typed; the app gets the login's transporter, vehicles and routes.
 * Local database only; removes what it makes.
 *
 *   DATABASE_URL=postgres://localhost:5432/costing_erp npx tsx db/dispatch-transport-selftest.ts
 */
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local database only.");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require("node:module"); const p = require.resolve("server-only");
require.cache[p] = new m.Module(p); require.cache[p].loaded = true; require.cache[p].exports = {};
let failures = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failures++; };

(async () => {
  const { one, query, pool } = await import("@/lib/db");
  const { createTrip, updateTrip, getTrip, riderMaster, masterVehicles, routeAssignments } = await import("@/lib/dispatch");

  const tag = String(Date.now()).slice(-6);
  const day = `2099-0${1 + (Number(tag) % 9)}-${String(1 + (Number(tag) % 28)).padStart(2, "0")}`;
  const made = { firm: null as string | null, product: null as string | null, orders: [] as string[], channel: null as string | null,
    trips: [] as number[], riders: [] as number[], route: null as number | null, transporters: [] as string[] };
  try {
    const scenario = (await one<{ id: string }>(`select id from scenario order by (status = 'active') desc, created_at desc limit 1`))!.id;
    const transporter = async (name: string) => {
      const id = (await one<{ id: string }>(
        `insert into transporter (scenario_id, section, code, name) values ($1, 'delivery', $2, $3) returning id`,
        [scenario, `selftest_${name.toLowerCase()}_${tag}`, `Selftest ${name} ${tag}`]))!.id;
      made.transporters.push(id);
      return id;
    };
    const vehicle = async (t: string, no: string, driver: string | null) => (await one<{ id: string }>(
      `insert into transporter_vehicle (transporter_id, vehicle_no, driver_name, driver_phone) values ($1, $2, $3, $4) returning id`,
      [t, no, driver, driver ? "9826012345" : null]))!.id;
    const t1 = await transporter("Balaji"), t2 = await transporter("Mahadev");
    const v1 = await vehicle(t1, `CG04AA${tag.slice(-4)}`, "Ramesh");
    const v2 = await vehicle(t2, `CG07BB${tag.slice(-4)}`, "Suresh");
    const rider = (await one<{ id: number }>(
      `insert into shop_rider (name, phone, pin_hash, kind, vehicle_no, transporter_id) values ($1, $2, 'x', 'transporter', 'OLD 1', $3) returning id`,
      [`Selftest Login ${tag}`, `9${tag}111`.slice(0, 10), t1]))!.id;
    made.riders.push(rider);
    made.route = (await one<{ id: number }>(
      `insert into route_order_route (name, transporter_id, rider_id) values ($1, $2, $3) returning id`, [`Selftest Route ${tag}`, t1, rider]))!.id;

    // a confirmed trade order MIS has sent to Logistics
    let ch = await one<{ uid: string }>(`select uid from fp_channel where upper(channel_code) = 'DB'`);
    if (!ch) { ch = (await one<{ uid: string }>(`insert into fp_channel (channel, channel_code, auto_accept, level) values ('SELFTEST DB', 'DB', 0, 3) returning uid`))!; made.channel = ch.uid; }
    made.firm = (await one<{ uid: string }>(
      `insert into fp_firm (name, firm_code, country_code, active, parents, sales_report_mapping, channel_uid) values ($1, $2, 91, 1, '', '', $3) returning uid`,
      [`Selftest Transport ${tag}`, `TM${tag}`, ch.uid]))!.uid;
    made.product = (await one<{ uid: string }>(
      `insert into fp_product (sku_code, sku_name, mrp, dp, active, category, model_number, brand, sub_category, model_name, variant, tax_configuration_uid)
       select $1, 'Selftest Dahi', 100, 80, 1, 'Dahi', model_number, brand, sub_category, model_name, variant, tax_configuration_uid from fp_product limit 1 returning uid`, [`7${tag}`]))!.uid;
    const order = async () => {
      const uid = (await one<{ uid: string }>(
        `insert into fp_booking_order (order_uid, order_type, booking_time, total_item, week_of_month, total_quantity, total_cost, dealer_cost, status, from_firm_uid, app_kind, delivery_date)
         values (gen_random_uuid(), 'PRIMARY', now(), 1, 1, 10, 800, 800, 'Confirmed', $1, 'distributor', $2::date) returning uid`, [made.firm, day]))!.uid;
      await query(`insert into fp_booking_order_item (mrp, selling_price, quantity, stock, total_cost, booking_order_uid, product_uid) values (100, 80, 10, 0, 800, $1, $2)`, [uid, made.product]);
      await query(`insert into route_order_sent (order_uid, delivery_date, lot, sent_by) values ($1, $2, 1, 'Selftest')`, [uid, day]);
      made.orders.push(uid);
      return uid;
    };
    const a = await order(), b = await order();

    const mv = await masterVehicles();
    check(mv.some((v) => v.id === v1 && v.driverName === "Ramesh") && mv.some((v) => v.id === v2), "Dispatch is offered the master's vehicles with their drivers");
    check((await routeAssignments()).some((r) => r.id === made.route && r.masterId === t1 && r.riderId === rider), "Dispatch knows the route's transporter and login");

    const base = { date: day, routeId: made.route, routeName: "Selftest", transporterId: rider, notes: null };
    const c1 = await createTrip({ ...base, orderUids: [a], vehicleNo: null }, "Selftest");
    if (c1.ok) made.trips.push(c1.id);
    let t = c1.ok ? await getTrip(c1.id) : null;
    check(!!t && t.vehicleId === v1 && t.vehicleNo === `CG04AA${tag.slice(-4)}` && t.driverName === "Ramesh" && t.driverPhone === "9826012345",
      `nothing picked: the trip goes with the transporter's only vehicle and its driver, not the login's old number (${t?.vehicleNo}, ${t?.driverName})`);

    const wrong = c1.ok ? await updateTrip(c1.id, { orderUids: [a], transporterId: rider, vehicleNo: null, vehicleId: v2, notes: null }, "Selftest") : null;
    check(!!wrong && !wrong.ok && /another transporter/.test(wrong.error), "another transporter's vehicle is refused");

    const v1b = await vehicle(t1, `CG04ZZ${tag.slice(-4)}`, "Mohan");
    const typed = c1.ok ? await updateTrip(c1.id, { orderUids: [a], transporterId: rider, vehicleNo: ` cg 04 zz ${tag.slice(-4)} `, notes: null }, "Selftest") : null;
    t = c1.ok ? await getTrip(c1.id) : null;
    check(!!typed?.ok && t?.vehicleId === v1b && t?.driverName === "Mohan", "a typed number that is one of theirs picks that vehicle and its driver");

    const picked = c1.ok ? await updateTrip(c1.id, { orderUids: [a], transporterId: rider, vehicleNo: "IGNORED", vehicleId: v1, notes: null }, "Selftest") : null;
    t = c1.ok ? await getTrip(c1.id) : null;
    check(!!picked?.ok && t?.vehicleId === v1 && t?.vehicleNo === `CG04AA${tag.slice(-4)}`, "a picked vehicle wins over a typed number");

    const other = c1.ok ? await updateTrip(c1.id, { orderUids: [a], transporterId: rider, vehicleNo: "mh 12 xy 1", notes: null }, "Selftest") : null;
    t = c1.ok ? await getTrip(c1.id) : null;
    check(!!other?.ok && t?.vehicleId === null && t?.vehicleNo === "MH 12 XY 1" && t?.driverName === null, "a vehicle not in the master is kept as typed, with no driver");

    const two = await createTrip({ ...base, orderUids: [b], vehicleNo: null }, "Selftest");
    if (two.ok) made.trips.push(two.id);
    t = two.ok ? await getTrip(two.id) : null;
    check(!!t && t.vehicleId === null && t.vehicleNo === "OLD 1", "with two vehicles and none picked, the login's own number stays (Dispatch has to pick)");

    const rm = await riderMaster(rider);
    check(rm.transporter === `Selftest Balaji ${tag}` && rm.vehicles.length === 2 && rm.vehicles.some((v) => v.driverName === "Ramesh") && rm.routes.includes(`Selftest Route ${tag}`),
      `the app gets the login's transporter, vehicles with drivers, and routes (${JSON.stringify(rm)})`);
    await query(`update transporter_vehicle set active = false where id = $1`, [v1b]);
    check((await riderMaster(rider)).vehicles.length === 1, "a vehicle switched off in the master leaves the app");
  } finally {
    if (made.trips.length) await query(`delete from dist_trip where id = any($1::int[])`, [made.trips]);
    if (made.orders.length) {
      await query(`delete from dist_order_event where order_uid = any($1::uuid[])`, [made.orders]);
      await query(`delete from fp_booking_order_item where booking_order_uid = any($1::uuid[])`, [made.orders]);
      await query(`delete from fp_booking_order where uid = any($1::uuid[])`, [made.orders]);
      await query(`delete from master_audit where record_id = any($1::text[])`, [made.orders]);
    }
    if (made.product) await query(`delete from fp_product where uid = $1`, [made.product]);
    if (made.firm) await query(`delete from fp_firm where uid = $1`, [made.firm]);
    if (made.channel) await query(`delete from fp_channel where uid = $1`, [made.channel]);
    if (made.route) await query(`delete from route_order_route where id = $1`, [made.route]);
    if (made.riders.length) await query(`delete from shop_rider where id = any($1::int[])`, [made.riders]);
    if (made.transporters.length) await query(`delete from transporter where id = any($1::uuid[])`, [made.transporters]);
    await pool.end();
  }
  console.log(failures ? `${failures} check(s) failed` : "All checks passed");
  process.exit(failures ? 1 : 0);
})();
