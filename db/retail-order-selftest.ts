/**
 * Self-test of the Gaia app's daily distributor order (src/lib/shop/retail-order.ts): tomorrow's subscription orders
 * and today's one-time orders (not cancelled, not yesterday's) become one order for the retail account, booked by its
 * distributor login for tomorrow; a product off its price list is left out; later app orders update it; a repeat run
 * changes nothing; before 9:30 PM it waits. Local database only; removes what it makes.
 *
 *   npx tsx db/retail-order-selftest.ts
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
  const { addDays, todayIST } = await import("@/lib/shop/subscriptions");
  const tag = `t${Date.now().toString().slice(-6)}`;
  process.env.D2C_RETAIL_FIRM = `GR${tag}`;
  const { runRetailOrder, noteFor } = await import("@/lib/shop/retail-order");

  const chan = (await one<{ uid: string }>(`select uid from fp_channel where channel_code = 'MFS'`))!;
  const company = (await one<{ uid: string }>(`select f.uid from fp_firm f join fp_channel c on c.uid = f.channel_uid where c.level = 1 limit 1`))!;
  const firm = (await one<{ uid: string }>(
    `insert into fp_firm (uid, name, firm_code, country_code, active, parents, sales_report_mapping, channel_uid, parent_firm_uid, state_state)
     values (gen_random_uuid(), $1, $2, 91, 1, '', '', $3, $4, 'CHHATTISGARH') returning uid`, [`Gaia Dairy Retail App ${tag}`, `GR${tag}`, chan.uid, company.uid]))!;
  const prods = await query<{ uid: string; sku: string }>(`select uid, sku_code as sku from fp_product where sku_code in ('T-MILK', 'T-GOLD')`);
  const staff = (await one<{ uid: string }>(`select uid from fp_staff limit 1`))!;
  const slab = (await one<{ uid: string }>(`insert into fp_slab (uid, name, created_staff_uid, updated_staff_uid) values (gen_random_uuid(), $1, $2, $2) returning uid`, [`Selftest ${tag}`, staff.uid]))!;
  for (const pr of prods) {
    await query(`insert into fp_slab_rate (uid, sp, dp, max_allowed_discount, slab_uid, product_uid) values (gen_random_uuid(), 28, 28, 0, $1, $2)`, [slab.uid, pr.uid]).catch(async () =>
      query(`insert into fp_slab_rate (sp, dp, max_allowed_discount, slab_uid, product_uid) values (28, 28, 0, $1, $2)`, [slab.uid, pr.uid]));
  }
  await query(`insert into fp_slab_firm_mapping (uid, firm_uid, slab_uid, assigned_staff_uid) values (gen_random_uuid(), $1, $2, $3)`, [firm.uid, slab.uid, staff.uid]).catch(async () =>
    query(`insert into fp_slab_firm_mapping (firm_uid, slab_uid, assigned_staff_uid) values ($1, $2, $3)`, [firm.uid, slab.uid, staff.uid]));
  const other = `ZZ${tag}`; // a product this account cannot order (an app product with no Gaia product of that code)
  const login = (await one<{ id: number }>(`insert into dist_login (kind, firm_uid, phone, pin_hash) values ('distributor', $1, $2, 'x') returning id`, [firm.uid, `9${Date.now().toString().slice(-9)}`]))!.id;

  const today = todayIST();
  const tomorrow = addDays(today, 1);
  const shopIds: number[] = [];
  // the app's orders are counted by day; the test moves the other days' real orders aside by counting only its own
  const before = await query<{ sku: string; qty: number }>(
    `select i.sku_code as sku, sum(i.qty)::int as qty from shop_order o join shop_order_item i on i.order_id = o.id
      where o.status <> 'cancelled' and (o.subscription_day = $2::date or (o.subscription_day is null and (o.created_at at time zone 'Asia/Kolkata')::date = $1::date)) group by 1`,
    [today, tomorrow]);
  if (before.length) throw new Error("The local database already has app orders for today/tomorrow; run the test on a clean day.");
  const order = async (sub: string | null, items: Array<[string, number]>, opts: { status?: string; created?: string } = {}) => {
    const o = (await one<{ id: number }>(
      `insert into shop_order (name, phone, address, subtotal, total, status, subscription_day, created_at)
       values ($1, '9000000000', 'Test', 0, 0, $2, $3, coalesce($4::timestamptz, now())) returning id`,
      [`Selftest ${tag}`, opts.status ?? "placed", sub, opts.created ?? null]))!;
    shopIds.push(o.id);
    for (const [sku, qty] of items) await query(`insert into shop_order_item (order_id, sku_code, name, qty, unit_price, line_total) values ($1, $2, $2, $3, 0, 0)`, [o.id, sku, qty]);
  };
  const lines = async (orderId?: number) => new Map((await query<{ sku: string; qty: number }>(
    `select p.sku_code as sku, sum(i.quantity)::int as qty from fp_booking_order b join fp_booking_order_item i on i.booking_order_uid = b.uid join fp_product p on p.uid = i.product_uid
      where b.order_id = $1 group by 1`, [orderId])).map((r) => [r.sku, r.qty]));

  try {
    await order(tomorrow, [["T-MILK", 2]]); // a subscription for tomorrow
    await order(tomorrow, [["T-MILK", 1], ["T-GOLD", 1]]);
    await order(null, [["T-GOLD", 3], [other, 1]]); // a one-time order today, one product off the price list
    await order(null, [["T-MILK", 5]], { status: "cancelled" });
    await order(null, [["T-MILK", 7]], { created: `${addDays(today, -1)} 12:00+05:30` }); // yesterday's
    await order(addDays(today, 2), [["T-MILK", 9]]); // the day after tomorrow

    const early = await runRetailOrder({ now: new Date(`${today}T12:00:00+05:30`) });
    check(early.action === "skipped", `before 9:30 PM it waits (${early.action})`);

    const r1 = await runRetailOrder({ force: true });
    check(r1.action === "placed" && !!r1.orderId && r1.day === tomorrow, `placed for tomorrow (${r1.action} #${r1.orderId} ${r1.day})`);
    const l1 = await lines(r1.orderId);
    check(l1.get("T-MILK") === 3 && l1.get("T-GOLD") === 4 && l1.size === 2,
      `tomorrow's subscriptions + today's one-time orders, no cancelled/yesterday/later (${[...l1].map(([s, q]) => `${s}x${q}`).join(" ")})`);
    check(!!r1.note?.includes(other), `the product off its price list is left out and said so (${r1.note})`);
    const o = await one<{ firm: string; login: number; kind: string; notes: string; delivery: string }>(
      `select from_firm_uid::text as firm, app_login_id as login, app_kind as kind, app_notes as notes, delivery_date::text as delivery from fp_booking_order where order_id = $1`, [r1.orderId]);
    check(o?.firm === firm.uid && o.login === login && o.kind === "distributor" && o.notes === noteFor(tomorrow) && o.delivery === tomorrow,
      `booked by the retail account's own login, notes "${o?.notes}", delivery ${o?.delivery}`);

    const r2 = await runRetailOrder({ force: true });
    check(r2.action === "unchanged" && r2.orderId === r1.orderId, `a repeat run changes nothing (${r2.action})`);

    await order(null, [["T-MILK", 4]]); // another one-time order tonight
    const r3 = await runRetailOrder({ force: true });
    const l3 = await lines(r3.orderId);
    check(r3.action === "updated" && r3.orderId === r1.orderId && l3.get("T-MILK") === 7 && l3.get("T-GOLD") === 4,
      `a later app order updates the same order (${r3.action} ${[...l3].map(([s, q]) => `${s}x${q}`).join(" ")})`);
    const n = await one<{ n: number }>(`select count(*)::int as n from fp_booking_order where from_firm_uid = $1`, [firm.uid]);
    check(n?.n === 1, `still one order for the day (${n?.n})`);

    process.env.D2C_RETAIL_ORDER = "off";
    check((await runRetailOrder({ force: true })).action === "skipped", "D2C_RETAIL_ORDER=off stops it");
    delete process.env.D2C_RETAIL_ORDER;
  } finally {
    const orders = await query<{ uid: string }>(`select uid from fp_booking_order where from_firm_uid = $1`, [firm.uid]);
    for (const { uid } of orders) {
      for (const t of ["dist_order_event", "dist_order_offer", "dist_ledger"]) await query(`delete from ${t} where order_uid = $1`, [uid]).catch(() => {});
      await query(`delete from dist_invoice where booking_order_uid = $1`, [uid]).catch(() => {});
      await query(`delete from fp_booking_order_item where booking_order_uid = $1`, [uid]);
      await query(`delete from fp_booking_order where uid = $1`, [uid]);
    }
    await query(`delete from shop_order where id = any($1)`, [shopIds]);
    await query(`delete from fp_slab_firm_mapping where firm_uid = $1`, [firm.uid]);
    await query(`delete from fp_slab_rate where slab_uid = $1`, [slab.uid]);
    await query(`delete from fp_slab where uid = $1`, [slab.uid]);
    await query(`delete from dist_login where id = $1`, [login]);
    await query(`delete from fp_firm where uid = $1`, [firm.uid]);
    await pool.end();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nAll passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
