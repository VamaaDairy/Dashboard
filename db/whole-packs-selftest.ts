/**
 * Self-test of selling a product by the whole crate / box only (db/142, app_product.whole_packs): the apps are told
 * (pack.whole), loose pieces are refused, the order line is all packs, Product Master switches it, and the other lists
 * are left as they were. Local database only; everything it changes is put back.
 *
 *   DATABASE_URL=postgres://localhost:5432/costing_erp npx tsx db/whole-packs-selftest.ts
 */
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local database only.");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require("node:module"); const p = require.resolve("server-only");
require.cache[p] = new m.Module(p); require.cache[p].loaded = true; require.cache[p].exports = {};
let failures = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failures++; };

(async () => {
  const { one, query, pool } = await import("@/lib/db");
  const { placeDistOrder, catalogFor } = await import("@/lib/distributor");
  const { updateProduct, appList } = await import("@/lib/products/app-products");

  const dist = (await one<{ uid: string; name: string }>(`select f.uid, f.name from fp_firm f join fp_channel ch on ch.uid = f.channel_uid where f.active = 1 and upper(ch.channel_code) <> 'RT' and ch.level > 1 and exists (select 1 from fp_booking_order b where b.from_firm_uid = f.uid) order by f.name limit 1`))!;
  const buyer = { id: 0, kind: "distributor", firmUid: dist.uid, staffUid: null, name: dist.name, phone: "" } as const;
  type Item = { sku: string; name: string; price: number; pack: { unit: string; per: number; base: string; whole: boolean } | null };
  const cat = ((await catalogFor(buyer as never, dist.uid)) ?? []) as Item[];
  const A = cat[0];
  const prod = (await one<{ uid: string; secondary: unknown; primary: unknown }>(`select uid, secondary_units as secondary, primary_unit as primary from fp_product where sku_code = $1`, [A.sku]))!;
  const listed = await query<{ channel: string; whole: boolean }>(`select channel, whole_packs as whole from app_product where product_uid = $1`, [prod.uid]);
  const made: number[] = [];
  try {
    // a box of 6 for the test, sold by the box only on the Distributors list
    await query(`update fp_product set primary_unit = '"PCS"', secondary_units = '{"BOX": 0.166666667, "PCS": 1}' where uid = $1`, [prod.uid]);
    check((await updateProduct("distributor", prod.uid, { wholePacks: true }, "self-test")).ok, "Product Master sets it to the box only");
    const row = (await appList("distributor")).products.find((x) => x.uid === prod.uid)!;
    check(row.wholePacks && row.pack?.unit === "BOX" && row.pack.per === 6, "the Product Master list shows BOX only, 6 a box");

    const item = ((await catalogFor(buyer as never, dist.uid)) as Item[]).find((x) => x.sku === A.sku)!;
    check(item.pack?.whole === true && item.pack.per === 6, "the app is told: BOX of 6, whole boxes only");
    const other = ((await catalogFor(buyer as never, dist.uid)) as Item[]).find((x) => x.sku !== A.sku && x.pack);
    check(!other || other.pack!.whole === false, "other pack products still take loose pieces");

    const loose = await placeDistOrder(buyer as never, { firmUid: dist.uid, lines: [{ sku: A.sku, qty: 8, packs: 1 }] });
    check(!loose.ok && /BOX only/.test(loose.error), `loose pieces are refused (${loose.ok ? "placed" : loose.error})`);

    // whole boxes: the line is all boxes, whatever split the app sent
    const ok = await placeDistOrder(buyer as never, { firmUid: dist.uid, lines: [{ sku: A.sku, qty: 12, packs: 0 }] });
    if (!ok.ok) throw new Error(ok.error);
    made.push(ok.orderId);
    const line = (await one<{ qty: number; units: Record<string, number> }>(
      `select i.quantity::float as qty, i.units from fp_booking_order_item i join fp_booking_order b on b.uid = i.booking_order_uid where b.order_id = $1`, [ok.orderId],
    ))!;
    check(line.qty === 12 && line.units?.BOX === 2 && line.units?.PCS === 0, `2 whole boxes are placed as 2 BOX (${JSON.stringify(line.units)})`);

    // the shop app never sells by the pack only
    await updateProduct("d2c", prod.uid, { wholePacks: true }, "self-test");
    const d2c = await one<{ whole: boolean }>(`select whole_packs as whole from app_product where channel = 'd2c' and product_uid = $1`, [prod.uid]);
    check(!d2c || d2c.whole === false, "the D2C list cannot be set to whole packs");

    check((await updateProduct("distributor", prod.uid, { wholePacks: false }, "self-test")).ok, "Product Master switches it back");
    const again = await placeDistOrder(buyer as never, { firmUid: dist.uid, lines: [{ sku: A.sku, qty: 8, packs: 1 }] });
    if (again.ok) made.push(again.orderId);
    check(again.ok, "then 1 BOX + 2 PCS is accepted again");
  } finally {
    for (const id of made) {
      const b = await one<{ uid: string }>(`select uid from fp_booking_order where order_id = $1`, [id]);
      if (!b) continue;
      await query(`delete from dist_order_event where order_uid = $1`, [b.uid]).catch(() => {});
      await query(`delete from dist_order_offer where order_uid = $1`, [b.uid]).catch(() => {});
      await query(`delete from dist_invoice where booking_order_uid = $1`, [b.uid]).catch(() => {});
      await query(`delete from dist_ledger where order_uid = $1`, [b.uid]).catch(() => {});
      await query(`delete from fp_booking_order_item where booking_order_uid = $1`, [b.uid]);
      await query(`delete from fp_booking_order where uid = $1`, [b.uid]);
    }
    await query(`update fp_product set primary_unit = $2, secondary_units = $3 where uid = $1`, [prod.uid, prod.primary === null ? null : JSON.stringify(prod.primary), prod.secondary === null ? null : JSON.stringify(prod.secondary)]);
    for (const l of listed) await query(`update app_product set whole_packs = $3 where product_uid = $1 and channel = $2`, [prod.uid, l.channel, l.whole]);
    await query(`delete from master_audit where actor = 'self-test'`);
    await pool.end();
  }
  console.log(failures ? `${failures} FAILED` : "all passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
