/**
 * Self-test of chains (src/lib/customers/chains.ts): customers on one Tally ledger are one chain; its stores side by
 * side, their orders together with each store marked, month by month, and the sales cut by store. One active store is
 * not a chain. Local database only; it removes what it makes.
 *
 *   DATABASE_URL=postgres://localhost:5432/costing_erp npx tsx db/chains-selftest.ts
 */
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local database only.");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require("node:module"); const p = require.resolve("server-only");
require.cache[p] = new m.Module(p); require.cache[p].loaded = true; require.cache[p].exports = {};
let failures = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failures++; };

(async () => {
  const { one, query, pool } = await import("@/lib/db");
  const { listChains, chainOf, chainProfile } = await import("@/lib/customers/chains");
  const { salesReport } = await import("@/lib/salesforce/report");
  const tag = String(Date.now()).slice(-6);
  const LEDGER = `Selftest Supermarts ${tag}`;
  const LONE = `Selftest Lone ${tag}`;
  const made = { firms: [] as string[], orders: [] as string[], channel: null as string | null };
  try {
    let ch = await one<{ uid: string }>(`select uid from fp_channel where upper(channel_code) = 'MFS'`);
    if (!ch) { ch = (await one<{ uid: string }>(`insert into fp_channel (channel, channel_code, auto_accept, level) values ('SELFTEST MFS', 'MFS', 0, 4) returning uid`))!; made.channel = ch.uid; }
    const firm = async (name: string, ledger: string, active = 1) => {
      const uid = (await one<{ uid: string }>(
        `insert into fp_firm (name, firm_code, country_code, active, parents, sales_report_mapping, channel_uid, tally_name, city, latitude, longitude)
         values ($1, $2, 91, $3, '', '', $4, $5, 'Raipur', 21.25, 81.63) returning uid`,
        [`${name} ${tag}`, `SC${tag}${made.firms.length}`, active, ch!.uid, ledger],
      ))!.uid;
      made.firms.push(uid);
      return uid;
    };
    const a = await firm("Selftest Mart Ring Road", LEDGER);
    const b = await firm("Selftest Mart Devpuri", LEDGER);
    await firm("Selftest Mart Old", LEDGER, 0);
    await firm("Selftest Lone Store", LONE);
    await firm("Selftest Lone Old", LONE, 0);
    const product = (await one<{ uid: string }>(`select uid from fp_product where active = 1 order by sku_code limit 1`))!;
    const order = async (from: string, value: number, status = "Pending") => {
      const uid = (await one<{ uid: string }>(
        `insert into fp_booking_order (order_uid, order_type, booking_time, total_item, week_of_month, total_quantity, total_cost, dealer_cost, status, from_firm_uid, app_kind)
         values (gen_random_uuid(), 'Primary', now(), 1, 1, 1, $2, $2, $3, $1, null) returning uid`,
        [from, value, status],
      ))!.uid;
      made.orders.push(uid);
      await query(`insert into fp_booking_order_item (mrp, selling_price, quantity, stock, total_cost, booking_order_uid, product_uid) values ($1, $1, 1, 0, $1, $2, $3)`, [value, uid, product.uid]);
    };
    await order(a, 1200); await order(a, 300); await order(b, 800); await order(b, 999, "Cancelled");

    const chains = await listChains();
    const mine = chains.find((c) => c.ledger === LEDGER);
    check(!!mine && mine.active === 2 && mine.stores === 3, `two active stores on one ledger are a chain (${mine?.active} active of ${mine?.stores})`);
    check(mine?.orders90 === 3 && mine.value90 === 2300, `its orders add up, cancelled left out (${mine?.orders90}, ${mine?.value90})`);
    check(!chains.some((c) => c.ledger === LONE), "one active store is not a chain");
    const of = await chainOf(a);
    check(of?.ledger === LEDGER && of.stores === 2, "a store knows its chain");
    check((await chainOf(made.firms[3])) === null, "a lone store has no chain");
    const prof = await chainProfile(LEDGER);
    const ra = prof?.stores.find((s) => s.uid === a);
    check(!!prof && prof.stores.length === 3 && ra?.orders === 2 && ra.value === 1500, `each store keeps its own figures (${ra?.orders}, ${ra?.value})`);
    check(prof?.orders.length === 4 && prof.orders.every((o) => !!o.storeUid), "the chain's orders list every store's orders, each marked with its store");
    check(prof?.totals.value === 2300 && prof.months.at(-1)?.byStore[a] === 1500 && prof.months.at(-1)?.byStore[b] === 800, "month by month, store by store");
    check((await chainProfile(LONE)) === null, "no chain page for a lone store");
    const today = (await one<{ d: string }>(`select (now() at time zone 'Asia/Kolkata')::date::text as d`))!.d;
    const byStore = await salesReport({ from: today, to: today, kind: "all", stores: prof!.stores.map((s) => s.uid) }, "retailer");
    check(byStore.total.value === 2300 && byStore.rows.length === 2 && byStore.rows[0].key === a, `sales by store (${byStore.total.value} over ${byStore.rows.length})`);
  } finally {
    await query(`delete from fp_booking_order_item where booking_order_uid = any($1::uuid[])`, [made.orders]);
    await query(`delete from fp_booking_order where uid = any($1::uuid[])`, [made.orders]);
    await query(`delete from fp_firm where uid = any($1::uuid[])`, [made.firms]);
    if (made.channel) await query(`delete from fp_channel where uid = $1`, [made.channel]);
    await pool.end();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nAll checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(String(e).slice(0, 800)); process.exit(1); });
