/**
 * Self-test of the Instamart PO trigger (src/lib/instamart): the PO Excel is read (every store's PO, its dates, item
 * codes and pieces), each PO is placed once as an order for its store at the store's own price list on the PO's
 * delivery date, a store that already has an order that day is skipped, an unknown item or store fails with why, and
 * only Instamart's PO mails are taken. Local database only; removes what it makes.
 *
 *   PO_SAMPLES=<folder of the sample PO .xlsx files> npx tsx db/instamart-po-selftest.ts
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
  const { readPoExcel, placePo, poDate } = await import("@/lib/instamart/po");
  const { isPoMail } = await import("@/lib/instamart/mail");
  const { placedVia } = await import("@/app/app-orders/parts");
  const tag = `t${Date.now().toString().slice(-6)}`;

  // 1. the Excel, from the real sample mails when given
  check(poDate("Dec 6, 2026") === "2026-12-06" && poDate("Jan 12, 2027") === "2027-01-12" && poDate("x") === null, "PO dates are read");
  const dir = process.env.PO_SAMPLES;
  if (dir) {
    const files: string[] = [];
    const walk = (d: string) => { for (const f of fs.readdirSync(d)) { const x = path.join(d, f); if (fs.statSync(x).isDirectory()) walk(x); else if (x.endsWith(".xlsx")) files.push(x); } };
    walk(dir);
    const all = (await Promise.all(files.map((f) => readPoExcel(fs.readFileSync(f))))).flat();
    check(files.length === 3 && all.length === 6, `3 PO Excels hold 6 store POs (${files.length} files, ${all.length} POs)`);
    const surya = all.find((x) => x.podId === "1403369");
    check(!!surya && surya.podName === "Swinsta Ent Pvt Ltd - Surya Residency" && surya.poNumber === "20261206-1403369-76723147-1403369"
      && surya.poDate === "2026-12-04" && surya.deliveryDate === "2026-12-06", "a PO's store, number and dates");
    check(JSON.stringify(surya?.lines.map((l) => [l.code, l.qty, l.rate])) === JSON.stringify([["248009", 12, 71.43], ["298152", 30, 29], ["641587", 1, 75]]),
      `its lines: item code, pieces and Instamart's rate (${JSON.stringify(surya?.lines)})`);
    const purnea = all.filter((x) => ["1400987", "1400981", "1400982", "1400986"].includes(x.podId));
    check(purnea.length === 4 && purnea.every((x) => x.lines.length === 2), "one mail with 4 stores gives 4 POs of 2 lines each");
  } else console.log("(PO_SAMPLES not given: the sample Excels are not read)");

  // 2. placing: a store (by name), its own price list, Instamart codes linked to our products
  const ch = (await one<{ uid: string }>(`select uid from fp_channel where channel_code = 'MFS'`))!;
  const company = (await one<{ uid: string }>(`select f.uid from fp_firm f join fp_channel c on c.uid = f.channel_uid where c.level = 1 limit 1`))!;
  const storeName = `Swinsta Ent Pvt Ltd - Selftest ${tag}`;
  const firm = (await one<{ uid: string }>(
    `insert into fp_firm (uid, name, firm_code, country_code, active, parents, sales_report_mapping, channel_uid, parent_firm_uid, state_state)
     values (gen_random_uuid(), $1, $2, 91, 1, '', '', $3, $4, 'CHHATTISGARH') returning uid`, [storeName, `IM${tag}`, ch.uid, company.uid]))!;
  const prods = await query<{ uid: string; sku: string }>(`select uid, sku_code as sku from fp_product where sku_code in ('T-MILK', 'T-GOLD')`);
  const milk = prods.find((x) => x.sku === "T-MILK")!;
  const staff = (await one<{ uid: string }>(`select uid from fp_staff limit 1`))!;
  const slab = (await one<{ uid: string }>(`insert into fp_slab (uid, name, created_staff_uid, updated_staff_uid) values (gen_random_uuid(), $1, $2, $2) returning uid`,
    [`Selftest list ${tag}`, staff.uid]))!;
  await query(`insert into fp_slab_rate (uid, sp, dp, max_allowed_discount, slab_uid, product_uid) values (gen_random_uuid(), 28, 28, 0, $1, $2)`, [slab.uid, milk.uid]).catch(async () =>
    query(`insert into fp_slab_rate (sp, dp, max_allowed_discount, slab_uid, product_uid) values (28, 28, 0, $1, $2)`, [slab.uid, milk.uid]));
  await query(`insert into fp_slab_firm_mapping (uid, firm_uid, slab_uid, assigned_staff_uid) values (gen_random_uuid(), $1, $2, $3)`, [firm.uid, slab.uid, staff.uid]).catch(async () =>
    query(`insert into fp_slab_firm_mapping (firm_uid, slab_uid, assigned_staff_uid) values ($1, $2, $3)`, [firm.uid, slab.uid, staff.uid]));
  await query(`insert into instamart_item (code, sku, name) values ($1, 'T-MILK', 'test milk'), ($2, 'T-GOLD', 'test gold')`, [`9${tag}1`, `9${tag}2`]);

  const day = "2031-01-15";
  const po = (n: string, lines: Array<[string, number]>, extra: Partial<{ podName: string; deliveryDate: string }> = {}) => ({
    poNumber: `PO-${tag}-${n}`, podId: `POD${tag}${extra.podName ? n : ""}`, podName: extra.podName ?? storeName, poDate: "2031-01-13",
    deliveryDate: extra.deliveryDate ?? day, lines: lines.map(([code, qty]) => ({ code, desc: code, qty, rate: 1 })),
  });
  const made: string[] = [];
  let officer: { uid: string } | null = null;
  let officerLogin = 0;
  try {
    // the store has no sales officer yet: nobody to book it
    const none = await placePo(po("0", [[`9${tag}1`, 24]], { deliveryDate: "2031-01-14" }), "msg-0");
    check(none.status === "failed" && /sales officer/.test(none.note ?? ""), `with no sales officer it is not placed (${none.note})`);
    // its sales officer, with a Salesforce login
    officer = (await one<{ uid: string }>(
      `insert into fp_staff (uid, first_name, country_code, designation_uid, firm_uid, active)
       select gen_random_uuid(), $1, country_code, designation_uid, firm_uid, 1 from fp_staff limit 1 returning uid`, [`Nehal${tag}`]))!;
    officerLogin = (await one<{ id: number }>(`insert into dist_login (kind, staff_uid, phone, pin_hash) values ('salesman', $1, $2, 'x') returning id`, [officer.uid, `9${Date.now().toString().slice(-9)}`]))!.id;
    await query(`update fp_firm set sales_contact_uid = $2 where uid = $1`, [firm.uid, officer.uid]);

    const dry = await placePo(po("1", [[`9${tag}1`, 24], [`9${tag}2`, 2]]), null, { dryRun: true });
    check(dry.status === "placed" && !(await one(`select 1 from instamart_po where po_number = $1`, [`PO-${tag}-1`])) && !(await one(`select 1 from fp_booking_order where from_firm_uid = $1`, [firm.uid])),
      `a dry run writes nothing (${dry.note})`);

    const r = await placePo(po("1", [[`9${tag}1`, 24], [`9${tag}2`, 2]]), "msg-1");
    check(r.status === "placed" && !!r.orderId, `the PO is placed as an order (${r.status} ${r.orderId ?? ""} ${r.note ?? ""})`);
    const b = await one<{ uid: string; delivery: string; notes: string; app_kind: string }>(
      `select uid, delivery_date::text as delivery, app_notes as notes, app_kind from fp_booking_order where order_id = $1`, [r.orderId]);
    if (b) made.push(b.uid);
    check(b?.delivery === day, `for the PO's delivery date (${b?.delivery})`);
    check(b?.notes === `Instamart PO PO-${tag}-1`, `marked with the PO number (${b?.notes})`);
    const by = await one<{ kind: string; staff: string; login: number }>(`select app_kind as kind, staff_uid::text as staff, app_login_id as login from fp_booking_order where uid = $1`, [b?.uid]);
    check(by?.kind === "salesman" && by.staff === officer.uid && Number(by.login) === officerLogin, "booked by the store's sales officer, from their login");
    const shown = placedVia({ appKind: "salesman", bookedBy: `Nehal${tag}`, notes: b?.notes });
    check(shown === `Sales officer Nehal${tag} · AI`, `the Dashboard shows it as theirs, marked AI ("${shown}")`);
    check(placedVia({ appKind: "salesman", bookedBy: "Nehal", notes: "call before 9" }) === "Sales officer Nehal", "their own orders are not marked AI");
    const lines = await query<{ sku: string; qty: number; rate: number }>(
      `select p.sku_code as sku, i.quantity::float as qty, i.selling_price::float as rate from fp_booking_order_item i join fp_product p on p.uid = i.product_uid where i.booking_order_uid = $1 order by 1`, [b?.uid]);
    check(JSON.stringify(lines.map((l) => [l.sku, l.qty])) === JSON.stringify([["T-GOLD", 2], ["T-MILK", 24]]), `the products and pieces (${JSON.stringify(lines)})`);
    check(lines.find((l) => l.sku === "T-MILK")?.rate === 28, "priced at the store's own price list, not Instamart's rate");
    check(!!(await one(`select 1 from instamart_store where pod_id = $1 and firm_uid = $2`, [`POD${tag}`, firm.uid])), "the store is remembered by its Instamart POD ID");

    const again = await placePo(po("1", [[`9${tag}1`, 24]]), "msg-1");
    check(again.status === "seen", "the same PO is not placed twice");

    const sameDay = await placePo(po("2", [[`9${tag}1`, 12]]), "msg-2");
    check(sameDay.status === "skipped" && sameDay.orderId === r.orderId, `a second PO for a day the store already has an order is skipped (${sameDay.note})`);

    const unknown = await placePo(po("3", [[`9${tag}1`, 12], ["000000", 1]], { deliveryDate: "2031-01-16" }), "msg-3");
    check(unknown.status === "failed" && /000000/.test(unknown.note ?? ""), `an item code not linked fails, saying which (${unknown.note})`);
    const nostore = await placePo(po("4", [[`9${tag}1`, 12]], { podName: "Swinsta Ent Pvt Ltd - Nowhere" }), "msg-4");
    check(nostore.status === "failed" && /Nowhere/.test(nostore.note ?? ""), `a store we don't have fails, saying which (${nostore.note})`);
    const old = await placePo(po("5", [[`9${tag}1`, 12]], { deliveryDate: "2020-01-01" }), "msg-5");
    check(old.status === "skipped" && /passed/.test(old.note ?? ""), `a PO whose delivery day has gone is not ordered (${old.note})`);
    const saved = await query<{ status: string }>(`select status from instamart_po where po_number like $1 order by po_number`, [`PO-${tag}-%`]);
    check(saved.map((s) => s.status).join(",") === "failed,placed,skipped,failed,failed,skipped",`every PO read is kept with what happened (${saved.map((s) => s.status)})`);

    // 3. only Instamart's PO mails
    check(isPoMail({ subject: "DSD PO || Swinsta Ent Pvt Ltd - Purnea - VAMAA DAIRY PRIVATE LIMITED - Raipur", from: { emailAddress: { address: "noreply@insta-sellers.com" } } }), "a DSD PO mail from Instamart is taken");
    check(!isPoMail({ subject: "DSD PO || fake", from: { emailAddress: { address: "someone@example.com" } } }), "the same subject from anyone else is not");
    check(!isPoMail({ subject: "GRN || 123", from: { emailAddress: { address: "noreply@insta-sellers.com" } } }), "other Instamart mail is not");
  } finally {
    for (const uid of made) {
      for (const t of ["dist_order_event", "dist_order_offer", "dist_ledger"]) await query(`delete from ${t} where order_uid = $1`, [uid]).catch(() => {});
      await query(`delete from dist_invoice where booking_order_uid = $1`, [uid]).catch(() => {});
      await query(`delete from fp_booking_order_item where booking_order_uid = $1`, [uid]);
      await query(`delete from fp_booking_order where uid = $1`, [uid]);
    }
    await query(`delete from instamart_po where po_number like $1`, [`PO-${tag}-%`]);
    await query(`delete from instamart_store where pod_id like $1`, [`POD${tag}%`]);
    await query(`delete from instamart_item where code like $1`, [`9${tag}%`]);
    await query(`delete from fp_slab_firm_mapping where firm_uid = $1`, [firm.uid]);
    await query(`delete from fp_slab_rate where slab_uid = $1`, [slab.uid]);
    await query(`delete from fp_slab where uid = $1`, [slab.uid]);
    await query(`delete from fp_firm where uid = $1`, [firm.uid]);
    if (officerLogin) await query(`delete from dist_login where id = $1`, [officerLogin]);
    if (officer) await query(`delete from fp_staff where uid = $1`, [officer.uid]);
    await pool.end();
  }
  console.log(failures ? `${failures} FAILED` : "instamart po selftest: all passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
