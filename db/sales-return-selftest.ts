/**
 * Self-test of complaints settling with a sales return (src/lib/cn/app.ts, src/lib/cn/sales-return.ts, db/138): a product
 * complaint with an issue per product, a service complaint, the older app body still accepted; the sales return made
 * from the lines (Tally items, the invoice's rate, GST, round-off, ledger, against the invoice, narration, the next SR
 * number after Tally's); its Tally file shaped like a real Tally Sales Return (SR/3589); downloading it; seeing it in the
 * Tally copy closing the complaint; and the office correcting the products. Local database only; removes what it makes.
 *
 *   DATABASE_URL=postgres://localhost:5432/costing_erp npx tsx db/sales-return-selftest.ts
 */
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local database only.");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require("node:module"); const p = require.resolve("server-only");
require.cache[p] = new m.Module(p); require.cache[p].loaded = true; require.cache[p].exports = {};
let failures = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failures++; };

(async () => {
  const { one, query, tx, pool } = await import("@/lib/db");
  const { readComplaint, raiseTrade, reviseLines, appView } = await import("@/lib/cn/app");
  const { prepareReturn, nextReturnNo, returnsFile, matchReturnsInTally } = await import("@/lib/cn/sales-return");

  const tag = String(Date.now()).slice(-6);
  const LEDGER = `Selftest Mart ${tag}`;
  const made = { firm: null as string | null, order: null as string | null, products: [] as string[], rp: [] as number[], complaints: [] as string[], channel: null as string | null, vouchers: [] as number[] };
  try {
    // ---- reading what the apps send
    const prodBody = readComplaint({ kind: "product", description: "Two products went bad", lines: [{ sku: "A", qty: 2, issue: "Leakage / damaged" }, { sku: "B", qty: 1, issue: "Short quantity" }] });
    check(typeof prodBody !== "string" && prodBody.kind === "product" && prodBody.lines[1].issue === "Short quantity" && prodBody.category === "Several product issues",
      "a product complaint keeps an issue per product");
    const serv = readComplaint({ kind: "service", issue: "Late delivery", description: "Came at 2pm instead of 7am", lines: [] });
    check(typeof serv !== "string" && serv.kind === "service" && serv.lines.length === 0 && serv.serviceIssue === "Late delivery", "a service complaint has no products");
    const old = readComplaint({ category: "Damaged / leaking pack", description: "Old app build", lines: [{ sku: "A", qty: 1 }] });
    check(typeof old !== "string" && old.kind === "product" && old.lines[0].issue === "Damaged / leaking pack", "the older app body is still accepted");
    check(typeof readComplaint({ kind: "product", description: "No issue given", lines: [{ sku: "A", qty: 1 }] }) === "string", "a product without an issue is refused");
    check(typeof readComplaint({ kind: "service", issue: "Bad weather", description: "Not a known issue" }) === "string", "an unknown service issue is refused");

    // ---- a party, two products set up for Tally, an order
    let ch = await one<{ uid: string }>(`select uid from fp_channel where upper(channel_code) = 'DB'`);
    if (!ch) { ch = (await one<{ uid: string }>(`insert into fp_channel (channel, channel_code, auto_accept, level) values ('SELFTEST DB', 'DB', 0, 3) returning uid`))!; made.channel = ch.uid; }
    made.firm = (await one<{ uid: string }>(
      `insert into fp_firm (name, firm_code, country_code, active, parents, sales_report_mapping, channel_uid, tally_name, state_state, address, pincode)
       values ($1, $2, 91, 1, '', '', $3, $4, 'Chhattisgarh', 'Kamal Vihar, Raipur', '492001') returning uid`,
      [`Selftest Mart ${tag}`, `SR${tag}`, ch.uid, LEDGER],
    ))!.uid;
    const prod = async (sku: string, name: string, item: string, ledger: string, pack: number) => {
      // a copy of any product with this SKU and name (the master needs its tax setup and the like)
      const uid = (await one<{ uid: string }>(
        `insert into fp_product (sku_code, sku_name, mrp, dp, active, category, model_number, brand, sub_category, model_name, variant, tax_configuration_uid)
         select $1, $2, 100, 80, 1, 'Dahi', model_number, brand, sub_category, model_name, variant, tax_configuration_uid from fp_product limit 1 returning uid`, [sku, name],
      ))!.uid;
      made.products.push(uid);
      const id = (await one<{ id: number }>(
        `insert into route_order_product (sku_no, name, category, tally_item, tally_ledger, tally_unit, pack_size, gst_pct) values ($1, $2, 'Dahi', $3, $4, $5, $6, 5) returning id`,
        [Number(sku), name, item, ledger, pack > 1 ? "CRT" : "PCS", pack],
      ))!.id;
      made.rp.push(id);
      return uid;
    };
    const skuA = `9${tag.slice(-4)}1`, skuB = `9${tag.slice(-4)}2`;
    const pa = await prod(skuA, "Selftest Kadhi Dahi 1 Kg", "Gaia Kadhi Dahi 1 Kg Crt (12 Pcs)", "Dahi Sales", 12);
    const pb = await prod(skuB, "Selftest Dahi Cup", "Gaia Dahi Cup 200 g", "Dahi Sales", 1);
    made.order = (await one<{ uid: string }>(
      `insert into fp_booking_order (order_uid, order_type, booking_time, total_item, week_of_month, total_quantity, total_cost, dealer_cost, status, from_firm_uid, app_kind)
       values (gen_random_uuid(), 'PRIMARY', now() - interval '2 days', 2, 1, 36, 1000, 1000, 'Delivered', $1, 'distributor') returning uid`, [made.firm],
    ))!.uid;
    await query(`insert into fp_booking_order_item (mrp, selling_price, quantity, stock, total_cost, booking_order_uid, product_uid) values (75, 63.26, 12, 0, 759.12, $1, $2), (25, 21, 24, 0, 504, $1, $3)`,
      [made.order, pa, pb]);
    // what Tally already has: SR/41 is the highest
    for (const [id, no] of [[990000000 + Number(tag) % 1000000, "SR/40"], [990500000 + Number(tag) % 1000000, "SR/41"]] as const) {
      await query(`insert into tally_voucher (id, date, type, number) values ($1, current_date, 'Sales Return', $2) on conflict (id) do nothing`, [id, no]);
      made.vouchers.push(id);
    }

    // ---- raised from the Distributors app: two products, each with its issue
    const i = readComplaint({ kind: "product", description: "Leaking and short", lines: [{ sku: skuA, qty: 1, issue: "Leakage / damaged" }, { sku: skuB, qty: 3, issue: "Short quantity" }] });
    if (typeof i === "string") throw new Error(i);
    const r = await raiseTrade({ id: 0, kind: "distributor", name: "Selftest", staffUid: null }, "distributor", made.order!, i);
    check(r.ok, `the complaint is raised (${r.ok ? r.complaintNo : r.error})`);
    const c = await one<{ id: string; kind: string; claim: number; items: Array<{ sku: string; qty: number; issue: string; unitPrice: number }> }>(
      `select id, kind, claim_value::float as claim, items from cn_complaint where booking_order_uid = $1`, [made.order]);
    made.complaints.push(c!.id);
    check(c?.kind === "product" && c.items.length === 2 && c.items[0].issue === "Leakage / damaged" && Math.abs(c.items[0].unitPrice - 63.26) < 0.01,
      "saved with each product's issue, priced as on the order");
    check(Math.abs((c?.claim ?? 0) - 126.26) < 0.01, `the claim is the products' value (${c?.claim})`);

    // ---- the office corrects the products before recommending
    await tx(async (cl) => {
      const rev = await reviseLines(cl, c!.id, [{ sku: skuA, qty: 1, issue: "Leakage / damaged" }, { sku: skuB, qty: 2, issue: "Short quantity" }]);
      await cl.query(`update cn_complaint set items = $2, claim_value = $3 where id = $1`, [c!.id, JSON.stringify(rev.lines), rev.claim]);
    });
    let threw = "";
    await tx(async (cl) => { await reviseLines(cl, c!.id, [{ sku: skuB, qty: 99, issue: "Short quantity" }]); }).catch((e) => { threw = e.message; });
    check(/at most 24/.test(threw), `a correction cannot go above the order (${threw})`);

    // ---- the sales return made from the lines
    const sr = await prepareReturn(c!.id);
    check(!!sr && sr.issues.length === 0 && sr.lines.length === 2, `the sales return is made (${sr?.issues.join("; ")})`);
    const la = sr!.lines.find((l) => l.item.includes("Kadhi"))!;
    check(la.unit === "CRT" && Math.abs(la.qty - 1 / 12) < 1e-6 && Math.abs(la.rate - 722.97) < 0.01,
      `in Tally's unit and rate, GST taken out (${la.qty.toFixed(3)} CRT @ ${la.rate})`);
    check(sr!.ledger === LEDGER && !sr!.interstate && sr!.cgst === sr!.sgst && sr!.cgst > 0, "to the party's ledger, CGST + SGST inside the state");
    check(Math.abs(sr!.taxable + sr!.cgst + sr!.sgst + sr!.roundoff - sr!.total) < 0.011 && Number.isInteger(sr!.total), `the total is rounded to the rupee (${sr!.total})`);
    check(/REASON - LEAKAGE \/ DAMAGED, SHORT QUANTITY, COMPLAINT NO\.- /.test(sr!.narration), `the narration gives the reasons (${sr!.narration})`);
    check(sr!.against === null, "no Tally bill for the order: on account");
    check((await nextReturnNo()) === "SR/42", "the next number follows Tally's highest");

    // ---- issued (as finance confirming does), downloaded, then seen in Tally
    await query(`update cn_complaint set stage = 'posted', cn_number = 'SR/42', cn_date = current_date, cn_value = $2, sales_return = $3 where id = $1`,
      [c!.id, sr!.total, JSON.stringify({ ...sr, number: "SR/42", date: new Date().toISOString().slice(0, 10) })]);
    check((await nextReturnNo()) === "SR/43", "our own issued number counts too");
    const v = appView((await one(`select c.id, c.complaint_no, c.stage, c.source, c.created_at, c.category, c.description, c.product_name, c.claim_value::float8 as claim_value,
      c.items, c.invoice_no, c.customer_name, c.approved_value::float8 as approved_value, c.cn_number, c.cn_value::float8 as cn_value, to_char(c.cn_date, 'YYYY-MM-DD') as cn_date,
      null::float8 as refund_value, null as refund_mode, null as refund_ref, null as refund_on, c.mis_remark, c.approval_remark, c.closure_remark, c.outcome, 0 as photos,
      null as order_ref, c.kind, c.service_issue, c.customer_name as party, c.raised_by_staff from cn_complaint c where id = $1`, [c!.id]))!);
    check(v.status === "Sales return issued" && v.salesReturn?.number === "SR/42" && v.lines[0].issue === "Leakage / damaged", "the apps see the sales return and each line's issue");
    const file = await returnsFile([c!.id]);
    const x = file?.xml ?? "";
    check(/<VOUCHER VCHTYPE="Sales Return"/.test(x) && /<VOUCHERTYPENAME>Sales Return<\/VOUCHERTYPENAME>/.test(x) && /<VOUCHERNUMBER>SR\/42<\/VOUCHERNUMBER>/.test(x),
      "the Tally file is a Sales Return voucher with its number");
    const party = x.slice(x.indexOf(`<LEDGERNAME>${LEDGER}</LEDGERNAME>`));
    check(/<ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE>/.test(party.slice(0, 200)) && new RegExp(`<AMOUNT>${sr!.total.toFixed(2)}</AMOUNT>`).test(party.slice(0, 300)),
      "the party is credited the total (like SR/3589)");
    check(/<STOCKITEMNAME>Gaia Kadhi Dahi 1 Kg Crt \(12 Pcs\)<\/STOCKITEMNAME>\s*<ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE>/.test(x) && /<GODOWNNAME>Plant<\/GODOWNNAME>/.test(x)
      && /<BATCHNAME>Primary Batch<\/BATCHNAME>/.test(x) && /<AMOUNT>-/.test(x), "items come back in: debited, Plant godown, Primary Batch");
    check(/<BILLTYPE>On Account<\/BILLTYPE>/.test(x) && /<NARRATION>REASON - /.test(x) && /<LEDGERNAME>Out Put CGST 2.5%<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>Yes/.test(x),
      "on account without an invoice, narration, tax debited");
    const marked = await one<{ at: string | null }>(`select sr_xml_at::text as at from cn_complaint where id = $1`, [c!.id]);
    check(!!marked?.at, "downloading marks it");
    // Tally now has SR/42
    const vid = 991000000 + Number(tag) % 1000000;
    await query(`insert into tally_voucher (id, date, type, number) values ($1, current_date, 'Sales Return', 'SR/42')`, [vid]);
    made.vouchers.push(vid);
    await matchReturnsInTally();
    const done = await one<{ stage: string; in_tally: string | null }>(`select stage, sr_in_tally_at::text as in_tally from cn_complaint where id = $1`, [c!.id]);
    check(done?.stage === "closed" && !!done.in_tally, "seen in Tally: booked, and the complaint closes");

    // ---- the party's sales officer hears of a new complaint (a service one here)
    const officer = await one<{ uid: string }>(`select uid from fp_staff order by created_at nulls last limit 1`);
    if (officer) {
      await query(`update fp_firm set sales_contact_uid = $2 where uid = $1`, [made.firm, officer.uid]);
      const s2 = readComplaint({ kind: "service", issue: "Late delivery", description: "Came at 2pm instead of 7am", lines: [] });
      if (typeof s2 === "string") throw new Error(s2);
      const r2 = await raiseTrade({ id: 0, kind: "distributor", name: "Selftest", staffUid: null }, "distributor", made.order!, s2);
      if (r2.ok) made.complaints.push((await one<{ id: string }>(`select id from cn_complaint where complaint_no = $1`, [r2.complaintNo]))!.id);
      await new Promise((res) => setTimeout(res, 300));
      const n = await one<{ id: number; title: string }>(
        `select id, title from emp_notice where staff_uid = $1 and created_by = 'Complaints' and body like $2 order by id desc limit 1`,
        [officer.uid, `${r2.ok ? r2.complaintNo : "x"}%`]);
      check(r2.ok && !!n && /New complaint from Selftest Mart/.test(n.title), `the sales officer gets an inbox notice (${n?.title ?? "none"})`);
      if (n) await query(`delete from emp_notice where id = $1`, [n.id]);
    }

    // ---- against the invoice when the order was billed
    const inv = { id: (await one<{ id: number }>(`select coalesce(max(id), 0) + 1 as id from route_order_bill`))!.id };
    const bill = await one<{ id: number }>(
      `insert into route_order_bill (voucher_no, voucher_date, order_date, party_name, ledger, taxable, tax, roundoff, total, data, created_by)
       values ($1, current_date - 2, current_date - 2, 'Selftest Mart', $2, 900, 45, 0, 945, '{}'::jsonb, 'selftest') returning id`, [`VD/26-27/9${tag}`, LEDGER],
    ).catch((e) => { console.log(e.message); return null; });
    if (bill) {
      await query(`insert into route_order_bill_order (bill_id, order_uid) values ($1, $2)`, [bill.id, made.order]);
      const sr2 = await prepareReturn(c!.id);
      check(sr2?.against === `VD/26-27/9${tag}` && /INV\.NO\.- VD\//.test(sr2.narration), "set against the order's Tally bill when there is one");
      await query(`delete from route_order_bill_order where bill_id = $1`, [bill.id]);
      await query(`delete from route_order_bill where id = $1`, [bill.id]);
    } else console.log(`skip  against the invoice (route_order_bill shape differs here; id ${inv.id})`);
  } finally {
    await query(`delete from cn_event where complaint_id = any($1::uuid[])`, [made.complaints]);
    await query(`delete from cn_complaint where id = any($1::uuid[]) or booking_order_uid = $2`, [made.complaints, made.order]);
    await query(`delete from tally_voucher where id = any($1::bigint[])`, [made.vouchers]);
    if (made.order) { await query(`delete from fp_booking_order_item where booking_order_uid = $1`, [made.order]); await query(`delete from fp_booking_order where uid = $1`, [made.order]); }
    await query(`delete from route_order_product where id = any($1::int[])`, [made.rp]);
    await query(`delete from fp_product where uid = any($1::uuid[]) and sku_code like '9%'`, [made.products]);
    if (made.firm) await query(`delete from fp_firm where uid = $1`, [made.firm]);
    if (made.channel) await query(`delete from fp_channel where uid = $1`, [made.channel]);
    await pool.end();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nAll checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(String(e).slice(0, 800)); process.exit(1); });
