/**
 * Self-test of our own batch numbers for what we pack (db/145): the format, the MFD it carries, UBD from shelf life,
 * saving a day's packing gives each packed SKU its number (kept once given), SKU letters can't be shared, two batches
 * can't share a number, a SKU made outside gets none, and the migration's SQL gives the same number as the code.
 * Local database only; everything it makes is removed.
 *
 *   set -a; source .env.local; set +a; npx tsx db/pack-batch-selftest.ts
 */
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local database only.");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require("node:module");
for (const [id, exports] of [["server-only", {}], ["next/cache", { revalidatePath: () => {}, revalidateTag: () => {} }]] as const) {
  const p = require.resolve(id);
  require.cache[p] = new m.Module(p); require.cache[p]!.loaded = true; require.cache[p]!.exports = exports;
}
let failures = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failures++; };

(async () => {
  const { batchNo, readBatchNo, ubdOf } = await import("@/lib/production/batch-code");
  const { one, query, pool } = await import("@/lib/db");

  // the format, as the plant prints it
  check(batchNo("2026-05-02", "A", "O") === "AA02EIO", "Plain Dahi 15 kg on 2 May 2026 is AA02EIO");
  check(batchNo("2026-05-02", "R", "D") === "AR02EID", "Toned Milk 500 ml on 2 May 2026 is AR02EID");
  check(batchNo("2026-12-05", "G", "Q") === "AG05LIQ", "Shrikhand box on 5 Dec 2026 is AG05LIQ");
  check(batchNo("2027-01-31", "K", "M") === "AK31AJM", "January 2027 is month A, year J");
  check(batchNo("2026-05-02", null, "O") === null && batchNo("2026-05-02", "a1", "O") === null, "no number without two letters");
  check(readBatchNo("AA02EIO")?.mfd === "2026-05-02", "the number gives back its MFD");
  check(readBatchNo("AA31BIO") === null, "31 February is not a batch number");
  check(ubdOf("2026-12-05", 17) === "2026-12-22" && ubdOf("2026-12-05", 0) === null, "UBD = MFD + shelf life");

  // a scenario of our own when none is active, and test SKUs in it
  const had = await one<{ id: string }>(`select id from scenario order by (status = 'active') desc, created_at desc limit 1`);
  const made = { scenario: null as string | null, skus: [] as string[] };
  try {
    if (!had) made.scenario = (await one<{ id: string }>(`insert into scenario (code, name, status) values ('selftest-batch', 'Batch selftest', 'active') returning id`))!.id;
    const scenario = had?.id ?? made.scenario!;
    const sku = async (code: string, p: string | null, s: string | null, shelf: number, outside = false) => {
      const r = (await one<{ id: string }>(
        `insert into sku (scenario_id, code, name, category, case_unit, pcs_per_case, shelf_life_days, batch_product, batch_size, made_outside, sort_order)
         values ($1, $2, $3, 'Test', 'CRT', 12, $4, $5, $6, $7, 9999) returning id`,
        [scenario, code, `Selftest ${code}`, shelf, p, s, outside]))!.id;
      made.skus.push(r);
      return r;
    };
    // letters no real SKU uses
    const a = await sku("ST-901", "Z", "Y", 17);
    const b = await sku("ST-902", "Z", "X", 5);
    const uht = await sku("ST-903", "Z", "W", 90, true);
    const none = await sku("ST-904", null, null, 7);

    const { saveSkuDay, saveSku } = await import("@/app/daily/sku-actions");
    const day = "2026-12-05";
    const row = (id: string, cases: string) => ({ sku_id: id, cases, loose_pcs: "0", materials: [] });
    const res = await saveSkuDay(day, [row(a, "10"), row(b, "3"), row(uht, "4"), row(none, "2")]);
    check(res.ok, `a day's packing saves${res.ok ? "" : `: ${res.error}`}`);
    const got = async (id: string) => one<{ batch_no: string | null; ubd: string | null; shelf_days: number | null }>(
      `select batch_no, to_char(ubd, 'YYYY-MM-DD') as ubd, shelf_days from sku_pack_day where sku_id = $1 and day = $2`, [id, day]);
    const ra = await got(a);
    check(ra?.batch_no === "AZ05LIY" && ra?.ubd === "2026-12-22" && ra?.shelf_days === 17, `packed SKU gets its number and UBD (${ra?.batch_no}, ${ra?.ubd})`);
    check((await got(b))?.batch_no === "AZ05LIX", "a second SKU of the same product gets a different number");
    check((await got(uht))?.batch_no === null, "a SKU made outside (UHT) gets no number of ours");
    check((await got(none))?.batch_no === null, "a SKU without letters is saved, with no number");

    // re-saving the day keeps the number even when the SKU's letters change
    await query(`update sku set batch_size = 'V' where id = $1`, [a]);
    await saveSkuDay(day, [row(a, "11")]);
    check((await got(a))?.batch_no === "AZ05LIY", "a number once given is kept as printed");
    await query(`update sku set batch_size = 'Y' where id = $1`, [a]);

    // no two SKUs share letters, from the setup and in the database
    const clash = await saveSku(b, { pcs_per_case: "12", bulk_product_id: "", bulk_qty_per_pc: "", pack_rate_per_pc: "", is_active: true, batch_product: "Z", batch_size: "Y" });
    check(!clash.ok && /already has batch letters/.test(clash.ok ? "" : clash.error), "the SKU setup refuses letters another SKU has");
    const half = await saveSku(b, { pcs_per_case: "12", bulk_product_id: "", bulk_qty_per_pc: "", pack_rate_per_pc: "", is_active: true, batch_product: "Z", batch_size: "" });
    check(!half.ok, "one letter without the other is refused");
    const kept = await saveSku(b, { pcs_per_case: "12", bulk_product_id: "", bulk_qty_per_pc: "", pack_rate_per_pc: "", is_active: true });
    check(kept.ok && (await one<{ s: string }>(`select batch_size as s from sku where id = $1`, [b]))?.s === "X", "saving setup without letters keeps them");
    let dbRefused = false;
    try { await query(`update sku set batch_product = 'Z', batch_size = 'Y' where id = $1`, [b]); } catch { dbRefused = true; }
    check(dbRefused, "the database refuses two SKUs with the same letters");
    let dupRefused = false;
    try { await query(`update sku_pack_day set batch_no = 'AZ05LIY' where sku_id = $1 and day = $2`, [b, day]); } catch { dupRefused = true; }
    check(dupRefused, "the database refuses two batches with the same number");

    // the migration's SQL gives the same number as the code, across months and years
    const days = ["2026-01-01", "2026-02-28", "2026-10-09", "2026-12-31", "2027-07-15", "2030-03-03"];
    const sqlNos = await query<{ d: string; no: string }>(
      `select d::text as d, 'A' || 'K' || to_char(d, 'DD') || chr(64 + extract(month from d)::int) || chr(65 + extract(year from d)::int - 2018) || 'M' as no
         from unnest($1::date[]) d`, [days]);
    check(sqlNos.every((r) => r.no === batchNo(r.d, "K", "M")), `SQL backfill matches the code (${sqlNos.map((r) => r.no).join(", ")})`);

    // the Batches page lists the day and finds by number
    const { packBatches } = await import("@/lib/production/pack-batches");
    const list = await packBatches(day, day);
    check(list.some((r) => r.batch_no === "AZ05LIY" && r.ubd === "2026-12-22" && r.pieces === 132), "Batches page lists the day's batches with pieces");
    const found = await packBatches("2000-01-01", "2000-01-01", "AZ05LIX");
    check(found.length === 1 && found[0].mfd === day, "Batches page finds a batch by its number on any day");

    // stock is the confirmed batches, in full until their UBD (sales not taken off)
    const { batchStock } = await import("@/lib/production/pack-batches");
    const inDate = await batchStock("2026-12-06");
    const sa = inDate.find((x) => x.sku_code === "ST-901");
    check(sa?.pieces === 132 && sa.batches.length === 1 && sa.batches[0].batch_no === "AZ05LIY", "stock shows the batch in full while in date");
    check(!inDate.some((x) => x.sku_code === "ST-903" || x.sku_code === "ST-904"), "stock leaves out packing with no batch number");
    check(!(await batchStock("2026-12-23")).some((x) => x.sku_code === "ST-901"), "a batch leaves stock the day after its UBD");
    check((await batchStock("2026-12-23", true)).some((x) => x.sku_code === "ST-901"), "and shows under past UBD");
    check(!(await batchStock("2026-12-04")).some((x) => x.sku_code === "ST-901"), "a batch is not in stock before its MFD");
  } finally {
    if (made.skus.length) {
      await query(`delete from sku_pack_material where sku_id = any($1::uuid[])`, [made.skus]);
      await query(`delete from sku where id = any($1::uuid[])`, [made.skus]);
    }
    if (made.scenario) await query(`delete from scenario where id = $1`, [made.scenario]);
    await pool.end();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})();
