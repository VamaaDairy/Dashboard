/**
 * Self-test of the DMart / Reliance PO trigger (src/lib/chain-po): the PO PDFs are read (store, number, dates, barcodes,
 * pieces), each PO is placed once as an order for its store, booked by the store's sales officer and marked AI; a store
 * can get several POs a day; an order booked some other way for that day is left alone; Reliance's change order revises
 * the PO's order; a draft, an unknown barcode or store is not ordered; only DMart's and Reliance's PO mails are taken.
 * Local database only; removes what it makes.
 *
 *   PO_SAMPLES=<folder of sample PO PDFs> npx tsx db/chain-po-selftest.ts
 */
import { config } from "dotenv";
import fs from "node:fs";
import path from "node:path";
config({ path: ".env.local" });
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local database only.");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require("node:module"); const p = require.resolve("server-only");
require.cache[p] = new m.Module(p); require.cache[p].loaded = true; require.cache[p].exports = {};
let failures = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failures++; };

(async () => {
  const { one, query, pool } = await import("@/lib/db");
  const { readChainPo } = await import("@/lib/chain-po/pdf");
  const { placeChainPo } = await import("@/lib/chain-po/po");
  const { isChainPoMail } = await import("@/lib/chain-po/mail");
  const { placedVia } = await import("@/app/app-orders/parts");
  const { isAiOrder } = await import("@/lib/instamart/note");
  const tag = `t${Date.now().toString().slice(-6)}`;

  // 1. the PDFs, from real sample mails when given
  const dir = process.env.PO_SAMPLES;
  if (dir) {
    const read = async (f: string, from = "") => readChainPo(new Uint8Array(fs.readFileSync(path.join(dir, f))), from);
    const files = fs.readdirSync(dir);
    const dm = files.find((f) => f.startsWith("dm4907-1"));
    const d = dm ? await read(dm) : null;
    check(d?.chain === "dmart" && d.poNumber === "4551217473" && d.store === "4907" && d.poDate === "2026-11-20" && d.deliveryDate === "2026-11-20",
      `a DMart PO: number, store and dates (${d?.poNumber} ${d?.store} ${d?.deliveryDate})`);
    check(d?.lines.length === 8 && d.lines[0].ean === "8906101510528" && d.lines[0].qty === 3 && d.lines[3].ean === "8906101510559" && d.lines[3].qty === 30,
      `its 8 lines by barcode and pieces, a wrapped name included (${d?.lines.map((l) => `${l.ean}x${l.qty}`).join(" ")})`);
    const dm1 = files.find((f) => f.startsWith("dm4901-1"));
    const d1 = dm1 ? await read(dm1, "purchase.4901@dmartindia.com") : null;
    check(d1?.store === "4901", `a DMart PO with no store mail takes the sender's store number (${d1?.store})`);
    const rel = files.find((f) => f.startsWith("rel-2"));
    const r = rel ? await read(rel) : null;
    check(r?.chain === "reliance" && r.poNumber === "9202857513" && r.store === "SA5J" && r.deliveryDate === "2026-11-21" && !r.draft && r.revision === 0,
      `a Reliance PO: number, site and delivery date (${r?.poNumber} ${r?.store} ${r?.deliveryDate})`);
    check(r?.lines.length === 8 && r.lines[0].ean === "8906101510627" && r.lines[0].qty === 120 && r.lines[0].mrp === 31,
      `cases read as pieces (${r?.lines[0]?.qty} pcs of ${r?.lines[0]?.desc})`);
    const ch = files.find((f) => f.startsWith("rel-1"));
    const c = ch ? await read(ch) : null;
    check(!!c && c.revision > 0 && c.lines.length === 2, `a change order is a revision (${c?.revision})`);
    const ft = files.find((f) => f.startsWith("ftpo"));
    const f = ft ? await read(ft) : null;
    check(!!f?.draft, "the FTPO is a draft");
  } else console.log("(PO_SAMPLES not given: the sample PDFs are not read)");

  // 2. placing
  const chan = (await one<{ uid: string }>(`select uid from fp_channel where channel_code = 'MFS'`))!;
  const company = (await one<{ uid: string }>(`select f.uid from fp_firm f join fp_channel c on c.uid = f.channel_uid where c.level = 1 limit 1`))!;
  const firm = (await one<{ uid: string }>(
    `insert into fp_firm (uid, name, firm_code, country_code, active, parents, sales_report_mapping, channel_uid, parent_firm_uid, state_state)
     values (gen_random_uuid(), $1, $2, 91, 1, '', '', $3, $4, 'CHHATTISGARH') returning uid`, [`D-Mart Selftest ${tag}`, `DM${tag}`, chan.uid, company.uid]))!;
  const prods = await query<{ uid: string; sku: string }>(`select uid, sku_code as sku from fp_product where sku_code in ('T-MILK', 'T-GOLD')`);
  const staff = (await one<{ uid: string }>(`select uid from fp_staff limit 1`))!;
  const slab = (await one<{ uid: string }>(`insert into fp_slab (uid, name, created_staff_uid, updated_staff_uid) values (gen_random_uuid(), $1, $2, $2) returning uid`, [`Selftest ${tag}`, staff.uid]))!;
  for (const pr of prods) {
    await query(`insert into fp_slab_rate (uid, sp, dp, max_allowed_discount, slab_uid, product_uid) values (gen_random_uuid(), 28, 28, 0, $1, $2)`, [slab.uid, pr.uid]).catch(async () =>
      query(`insert into fp_slab_rate (sp, dp, max_allowed_discount, slab_uid, product_uid) values (28, 28, 0, $1, $2)`, [slab.uid, pr.uid]));
  }
  await query(`insert into fp_slab_firm_mapping (uid, firm_uid, slab_uid, assigned_staff_uid) values (gen_random_uuid(), $1, $2, $3)`, [firm.uid, slab.uid, staff.uid]).catch(async () =>
    query(`insert into fp_slab_firm_mapping (firm_uid, slab_uid, assigned_staff_uid) values ($1, $2, $3)`, [firm.uid, slab.uid, staff.uid]));
  const ean1 = `99${tag}01`, ean2 = `99${tag}02`;
  await query(`insert into chain_po_item (ean, sku, name) values ($1, 'T-MILK', 'test milk'), ($2, 'T-GOLD', 'test gold')`, [ean1, ean2]);
  await query(`insert into chain_po_store (chain, store, store_name, firm_uid) values ('dmart', $1, 'Selftest', $3), ('reliance', $2, 'Selftest DC', $3)`, [`D${tag}`, `R${tag}`, firm.uid]);
  const officer = (await one<{ uid: string }>(
    `insert into fp_staff (uid, first_name, last_name, country_code, designation_uid, firm_uid, active)
     select gen_random_uuid(), $1, 'Parveen', country_code, designation_uid, firm_uid, 1 from fp_staff limit 1 returning uid`, [`Nusrat${tag}`]))!;
  const login = (await one<{ id: number }>(`insert into dist_login (kind, staff_uid, phone, pin_hash) values ('salesman', $1, $2, 'x') returning id`, [officer.uid, `9${Date.now().toString().slice(-9)}`]))!.id;
  await query(`update fp_firm set sales_contact_uid = $2 where uid = $1`, [firm.uid, officer.uid]);

  const day = "2031-02-10";
  type L = [string, number];
  const po = (chain: "dmart" | "reliance", n: string, lines: L[], x: Partial<{ store: string; deliveryDate: string; revision: number; draft: boolean }> = {}) => ({
    chain, poNumber: `${tag}${n}`, store: x.store ?? (chain === "dmart" ? `D${tag}` : `R${tag}`), storeName: "Selftest", poDate: "2031-02-09",
    deliveryDate: x.deliveryDate ?? day, revision: x.revision ?? 0, draft: x.draft ?? false,
    lines: lines.map(([ean, qty]) => ({ ean, desc: ean, qty, rate: 1, mrp: 1 })),
  });
  const orderOf = async (id?: number) => one<{ uid: string; notes: string; delivery: string; kind: string; staff: string; login: number }>(
    `select uid, app_notes as notes, delivery_date::text as delivery, app_kind as kind, staff_uid::text as staff, app_login_id as login from fp_booking_order where order_id = $1`, [id]);
  const linesOf = async (uid?: string) => (await query<{ sku: string; qty: number }>(
    `select p.sku_code as sku, i.quantity::float as qty from fp_booking_order_item i join fp_product p on p.uid = i.product_uid where i.booking_order_uid = $1 and coalesce(i.selling_price, 1) > 0 order by 1`, [uid]))
    .map((l) => `${l.sku}x${l.qty}`).join(",");
  try {
    const dry = await placeChainPo(po("dmart", "1", [[ean1, 6], [ean2, 3]]), null, { dryRun: true });
    check(dry.status === "placed" && !(await one(`select 1 from chain_po where po_number = $1`, [`${tag}1`])), `a dry run writes nothing (${dry.note})`);

    const a = await placeChainPo(po("dmart", "1", [[ean1, 6], [ean2, 3]]), "m1");
    const oa = await orderOf(a.orderId);
    check(a.status === "placed" && !!oa, `a DMart PO is placed (${a.status} ${a.orderId ?? ""} ${a.note ?? ""})`);
    check(oa?.delivery === day && oa.notes === `DMart PO ${tag}1`, `for its delivery date, noted with the PO (${oa?.delivery} "${oa?.notes}")`);
    check(oa?.kind === "salesman" && oa.staff === officer.uid && Number(oa.login) === login, "booked by the store's sales officer, from their login");
    const shown = placedVia({ appKind: "salesman", bookedBy: `Nusrat${tag} Parveen`, notes: oa?.notes });
    check(shown === `Sales officer Nusrat${tag} Parveen · AI`, `shown as theirs, marked AI ("${shown}")`);
    check(await linesOf(oa?.uid) === "T-GOLDx3,T-MILKx6", `products by barcode, in pieces (${await linesOf(oa?.uid)})`);
    check((await placeChainPo(po("dmart", "1", [[ean1, 6]]), "m1")).status === "seen", "the same PO is not placed twice");

    const b = await placeChainPo(po("dmart", "2", [[ean1, 12]]), "m2");
    check(b.status === "placed" && b.orderId !== a.orderId, `a second PO the same day is its own order (${b.status} #${b.orderId})`);

    const rel = await placeChainPo(po("reliance", "3", [[ean1, 120]], { deliveryDate: "2031-02-11" }), "m3");
    const orl = await orderOf(rel.orderId);
    check(rel.status === "placed" && orl?.notes === `Reliance PO ${tag}3` && isAiOrder(orl?.notes), `a Reliance PO is placed, marked AI ("${orl?.notes}")`);
    const chg = await placeChainPo(po("reliance", "3", [[ean1, 240], [ean2, 24]], { deliveryDate: "2031-02-11", revision: 1 }), "m4");
    check(chg.status === "changed" && chg.orderId === rel.orderId && await linesOf(orl?.uid) === "T-GOLDx24,T-MILKx240",
      `its change order revises the same order (${chg.status}: ${await linesOf(orl?.uid)})`);
    const lost = await placeChainPo(po("reliance", "9", [[ean1, 1]], { revision: 1 }), "m5");
    check(lost.status === "failed" && /no order/.test(lost.note ?? ""), `a change order with no order to change says so (${lost.note})`);

    const draft = await placeChainPo(po("reliance", "4", [[ean1, 1]], { draft: true }), "m6");
    check(draft.status === "skipped" && /draft/i.test(draft.note ?? ""), "a draft PO is not ordered");
    const unk = await placeChainPo(po("dmart", "5", [[ean1, 1], ["8900000000000", 1]]), "m7");
    check(unk.status === "failed" && /8900000000000/.test(unk.note ?? ""), `an unlinked barcode fails, saying which (${unk.note})`);
    const nostore = await placeChainPo(po("dmart", "6", [[ean1, 1]], { store: "0000" }), "m8");
    check(nostore.status === "failed" && /0000/.test(nostore.note ?? ""), `an unlinked store fails, saying which (${nostore.note})`);
    const old = await placeChainPo(po("dmart", "7", [[ean1, 1]], { deliveryDate: "2020-01-01" }), "m9");
    check(old.status === "skipped" && /passed/.test(old.note ?? ""), "a PO whose day has gone is not ordered");

    // an order booked by hand for a day: a PO for that day leaves it alone
    const hand = await placeChainPo(po("dmart", "8", [[ean1, 1]], { deliveryDate: "2031-02-12" }), "m10");
    await query(`update fp_booking_order set app_notes = 'by hand' where order_id = $1`, [hand.orderId]);
    const after = await placeChainPo(po("dmart", "10", [[ean1, 1]], { deliveryDate: "2031-02-12" }), "m11");
    check(after.status === "skipped" && after.orderId === hand.orderId, `a day with an order booked some other way is skipped (${after.note})`);

    // 3. only the chains' PO mails
    const mail = (a: string) => ({ from: { emailAddress: { address: a } } });
    check(isChainPoMail(mail("purchase.4907@dmartindia.com")) && isChainPoMail(mail("RRHO.Replenishment@ril.com")), "DMart store and Reliance replenishment mails are taken");
    check(!isChainPoMail(mail("donotreply@ril.com")) && !isChainPoMail(mail("Jata1.Mishra@ril.com")) && !isChainPoMail(mail("ratnesh.shukla@dmartindia.com")),
      "GRN, FTPO and other DMart mails are not");
  } finally {
    const made = await query<{ uid: string }>(`select uid from fp_booking_order where from_firm_uid = $1`, [firm.uid]);
    for (const { uid } of made) {
      for (const t of ["dist_order_event", "dist_order_offer", "dist_ledger"]) await query(`delete from ${t} where order_uid = $1`, [uid]).catch(() => {});
      await query(`delete from dist_invoice where booking_order_uid = $1`, [uid]).catch(() => {});
      await query(`delete from fp_booking_order_item where booking_order_uid = $1`, [uid]);
      await query(`delete from fp_booking_order where uid = $1`, [uid]);
    }
    await query(`delete from chain_po where po_number like $1`, [`${tag}%`]);
    await query(`delete from chain_po_store where firm_uid = $1`, [firm.uid]);
    await query(`delete from chain_po_item where ean in ($1, $2)`, [ean1, ean2]);
    await query(`delete from fp_slab_firm_mapping where firm_uid = $1`, [firm.uid]);
    await query(`delete from fp_slab_rate where slab_uid = $1`, [slab.uid]);
    await query(`delete from fp_slab where uid = $1`, [slab.uid]);
    await query(`delete from fp_firm where uid = $1`, [firm.uid]);
    await query(`delete from dist_login where id = $1`, [login]);
    await query(`delete from fp_staff where uid = $1`, [officer.uid]);
    await pool.end();
  }
  console.log(failures ? `${failures} FAILED` : "chain po selftest: all passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
