/**
 * Self-test of our own batch numbers for what we pack (db/145): the format, the MFD it carries, UBD from shelf life,
 * saving a day's packing gives each packed SKU its number (kept once given), SKU letters can't be shared, two batches
 * can't share a number, a SKU made outside gets none, and the migration's SQL gives the same number as the code.
 * Local database only; everything it makes is removed.
 *
 * Also: a SKU packed two ways (single + box of 6) gets two batch numbers and one stock total, switching one pack off
 * leaves the other, and 163 joins two split SKUs without changing what was packed.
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
  let extra: string | null = null;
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

    const { saveSkuDay, savePackType, saveSkuPacking, deletePackType, createSku } = await import("@/app/daily/sku-actions");
    const day = "2026-12-05";
    const pt = async (skuId: string, name = "Single") =>
      (await one<{ id: string }>(`select id from sku_pack_type where sku_id = $1 and name = $2`, [skuId, name]))!.id;
    const types = new Map<string, string>();
    for (const id of made.skus) types.set(id, await pt(id));
    check(types.size === 4, "a new SKU gets its first pack-type by itself");
    const row = (id: string, cases: string, loose = "0") => ({ pack_type_id: types.get(id) ?? id, cases, loose_pcs: loose, materials: [] });
    const setup = { name: "Single", pieces: "1", pcs_per_case: "12", case_unit: "CRT" };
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
    await query(`update sku_pack_type set batch_size = 'V' where sku_id = $1`, [a]);
    await saveSkuDay(day, [row(a, "11")]);
    check((await got(a))?.batch_no === "AZ05LIY", "a number once given is kept as printed");
    await query(`update sku_pack_type set batch_size = 'Y' where sku_id = $1`, [a]);

    // no two SKUs share letters, from the setup and in the database
    const clash = await savePackType(b, { ...setup, id: types.get(b), batch_product: "Z", batch_size: "Y" });
    check(!clash.ok && /already has batch letters/.test(clash.ok ? "" : clash.error), "the SKU setup refuses letters another SKU has");
    const half = await savePackType(b, { ...setup, id: types.get(b), batch_product: "Z", batch_size: "" });
    check(!half.ok, "one letter without the other is refused");
    let dbRefused = false;
    try { await query(`update sku_pack_type set batch_product = 'Z', batch_size = 'Y' where sku_id = $1`, [b]); } catch { dbRefused = true; }
    check(dbRefused, "the database refuses two pack-types with the same letters");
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

    // one SKU packed two ways: a single (CRT of 12) and a box of 6
    const add = await savePackType(a, { name: "Box of 6", pieces: "1", pcs_per_case: "6", case_unit: "CBX", batch_product: "Z", batch_size: "U", pack_rate_per_pc: "2" });
    check(add.ok, `a box of 6 is added to the SKU${add.ok ? "" : `: ${add.error}`}`);
    const box = await pt(a, "Box of 6");
    const day2 = "2026-12-08";
    const both = await saveSkuDay(day2, [row(a, "2", "3"), row(box, "5")]);
    check(both.ok, `single and box save on the same day${both.ok ? "" : `: ${both.error}`}`);
    const { getSkuDay } = await import("@/lib/production/sku");
    const rows = (await getSkuDay(day2)).filter((r) => r.sku_id === a);
    check(rows.length === 2 && rows.map((r) => r.batch_no).join() === "AZ08LIY,AZ08LIU" && rows.every((r) => r.alt_packs), `each pack has its own row and batch number (${rows.map((r) => r.batch_no).join(", ")})`);
    const st = (await batchStock(day2)).filter((x) => x.sku_code === "ST-901");
    check(st.length === 1 && st[0].pieces === 132 + 27 + 30 && st[0].batches.length === 3, `stock is one SKU: 11x12 + 2x12+3 + 5 boxes x 6 = ${st[0]?.pieces}`);
    const { getCosting } = await import("@/lib/costing/actual");
    const cost = (await getCosting(day2, day2)).skus.filter((x) => x.code === "ST-901");
    check(cost.length === 1 && cost[0].pcs === 57 && cost[0].cases * cost[0].pcs_per_case + cost[0].loose_pcs === 57 && cost[0].material_cost === 60, `costing counts 57 pieces once, with the box's packing cost only (${cost[0]?.pcs}, ₹${cost[0]?.material_cost})`);
    const { dayReportData } = await import("@/lib/production/day-report");
    const rep = JSON.stringify(await dayReportData(day2));
    check(rep.includes("Selftest ST-901 (Box of 6)"), "the day report lists the box on its own line");
    const { PACK_OPTIONS_SQL } = await import("@/lib/creditnote/data");
    const opts = await query<{ name: string; pcs_per_case: number }>(`select name, pcs_per_case from (${PACK_OPTIONS_SQL}) x where name like 'Selftest ST-901%' order by pack_order`, [scenario]);
    check(opts.length === 2 && opts[0].pcs_per_case === 12 && opts[1].pcs_per_case === 6, "credit notes offer both, each with its own case size");
    await saveSkuDay(day2, [row(box, "0")]);
    check((await getSkuDay(day2)).find((r) => r.pack_type_id === types.get(a))?.loose_pcs == 3, "clearing the box leaves the single as it was");
    await savePackType(a, { name: "Box of 6", id: box, pieces: "1", pcs_per_case: "6", case_unit: "CBX", batch_product: "Z", batch_size: "U", is_active: false });
    const left = (await getSkuDay("2026-12-09")).filter((r) => r.sku_id === a);
    check(left.length === 1 && left[0].pack_type_name === "Single", "switching the box off leaves the single on the list");
    check((await deletePackType(box)).ok && !(await deletePackType(types.get(b)!)).ok, "an unused pack can be removed, a packed or only one can't");
    check((await saveSkuPacking(types.get(a)!, [])).ok, "a pack's standing list saves");
    const mk = await createSku({ name: "Selftest new sku", pcs_per_case: "6", case_unit: "CBX" });
    const ns = await one<{ id: string; n: number; p: number }>(`select s.id, count(*)::int as n, max(t.pcs_per_case) as p from sku s join sku_pack_type t on t.sku_id = s.id where s.scenario_id = $1 and s.code = 'selftest_new_sku' group by s.id`, [scenario]);
    if (ns) made.skus.push(ns.id);
    check(mk.ok && ns?.n === 1 && ns.p === 6, "a SKU added on the Product Master has one pack-type with its case size");

    // 163 joins split SKUs, in a scenario of its own
    const { readFileSync } = await import("node:fs");
    const join = readFileSync("db/163_merge_single_box.sql", "utf8");
    extra = (await one<{ id: string }>(`insert into scenario (code, name, status) values ('selftest-join', 'Join selftest', 'draft') returning id`))!.id;
    const mk2 = async (code: string, pcs: number, s: string, active: boolean) => (await one<{ id: string }>(
      `insert into sku (scenario_id, code, name, category, case_unit, pcs_per_case, bulk_qty_per_pc, batch_product, batch_size, is_active)
       values ($1, $2, $3, 'Test', 'CBX', $4, 0.08, 'G', $5, $6) returning id`, [extra, code, `Join ${code}`, pcs, s, active]))!.id;
    const single = await mk2("1043", 12, "R", false), split = await mk2("1044", 6, "Q", true);
    await query(`insert into sku_pack_day (scenario_id, sku_id, day, cases, loose_pcs, batch_no) values ($1, $2, $3, 4, 1, 'AG05LIQ')`, [extra, split, day]);
    await query(join); await query(join);
    const after = await query<{ name: string; pcs_per_case: number; batch_size: string; on: boolean; m: string | null }>(
      `select name, pcs_per_case, batch_size, is_active as on, master_sku_no::text as m from sku_pack_type where sku_id = $1 order by sort_order`, [single]);
    const moved = await one<{ pcs: number; batch_no: string }>(`select ((d.cases * t.pcs_per_case + d.loose_pcs) * t.pieces)::float8 as pcs, d.batch_no from sku_pack_day d join sku_pack_type t on t.id = d.pack_type_id where d.sku_id = $1`, [single]);
    const act = await query<{ code: string; on: boolean }>(`select code, is_active as on from sku where scenario_id = $1 order by code`, [extra]);
    check(after.length === 2 && after[1].name === "Box of 6" && after[1].pcs_per_case === 6 && after[1].batch_size === "Q" && after[1].on && !after[0].on && after[1].m === "1044", "163 puts the box under the single's SKU, with its own letters and case size");
    check(moved?.pcs === 25 && moved.batch_no === "AG05LIQ", "what was packed keeps its pieces (25) and printed number");
    check(act[0].on && !act[1].on, "the joined SKU is on, the old box row is off");
  } finally {
    if (extra) await query(`delete from scenario where id = $1`, [extra]);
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
