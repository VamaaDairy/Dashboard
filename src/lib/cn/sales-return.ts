import "server-only";
import type { PoolClient } from "pg";
import { one, query } from "@/lib/db";
import { LEDGER_OF } from "@/lib/customers/chains";
import { COMPANY_STATE, PRIMARY_BATCH, lineOf, r2, totalsOf, type BillProduct, type Totals, type VoucherLine } from "@/lib/route-orders/calc";
import { tallyXml } from "@/lib/route-orders/tally-xml";
import type { Line } from "./app";

/**
 * The sales return a complaint settles with. In this project a sales return IS the sales return: Tally books it as a
 * "Sales Return" voucher, SR/NNNN, against the invoice the goods were billed on. It is made from the complaint's
 * product lines - each product's Tally item, unit and GST from the Route sheet's products, at the price on the invoice -
 * to the party's Tally ledger (its own, or its chain's), and downloaded as a Tally import file. Nothing is sent to Tally.
 */

export interface SalesReturn extends Totals {
  /** SR/NNNN once finance confirms it; null while it is only prepared */
  number: string | null;
  date: string | null;
  ledger: string;
  party: string;
  state: string | null;
  interstate: boolean;
  buyer: { address: string | null; gstin: string | null; pincode: string | null };
  /** the invoice the goods were billed on: the bill is set against it */
  against: string | null;
  narration: string;
  lines: VoucherLine[];
  /** what stops it being made (a product without a Tally item, a party without a ledger ...) */
  issues: string[];
}


/** The next free SR/ number: after the highest in Tally (from the copy) and the highest we have issued. */
export async function nextReturnNo(c?: PoolClient): Promise<string> {
  const sql = `select greatest(
      coalesce((select max((regexp_match(number, '^SR/(\\d+)$'))[1]::int) from tally_voucher where type = 'Sales Return'), 0),
      coalesce((select max((regexp_match(cn_number, '^SR/(\\d+)$'))[1]::int) from cn_complaint where cn_number like 'SR/%'), 0)) as n`;
  const n = c ? (await c.query<{ n: number }>(sql)).rows[0]?.n : (await one<{ n: number }>(sql))?.n;
  return `SR/${(n ?? 0) + 1}`;
}

interface Source {
  complaint_no: string; category: string; kind: string; service_issue: string | null; items: Line[] | null; invoice_no: string; source: string;
  firm_uid: string | null; booking_order_uid: string | null; customer_name: string;
}

/**
 * Prepares the sales return from a complaint's product lines. Rates are the invoice's (the order line's price per
 * piece, GST included), turned into Tally's unit and rate the same way the daily bills are.
 */
export async function prepareReturn(complaintId: string): Promise<SalesReturn | null> {
  const c = await one<Source>(
    `select complaint_no, category, kind, service_issue, items, invoice_no, source, firm_uid, booking_order_uid, customer_name
       from cn_complaint where id = $1`,
    [complaintId],
  );
  if (!c || c.source === "d2c" || c.kind === "service" || !(c.items ?? []).length) return null;
  const issues: string[] = [];
  const party = c.firm_uid
    ? await one<{ name: string; ledger: string | null; state: string | null; address: string | null; gstin: string | null; pincode: string | null }>(
        `select f.name, ${LEDGER_OF("f")} as ledger, coalesce(tl.state, f.state_state) as state,
                coalesce(tl.address, f.address) as address, coalesce(nullif(trim(f.gstin), ''), tl.gstin) as gstin, coalesce(tl.pincode, f.pincode) as pincode
           from fp_firm f left join tally_ledger tl on tl.name = ${LEDGER_OF("f")} where f.uid = $1`,
        [c.firm_uid],
      )
    : null;
  if (!party?.ledger) issues.push(`${c.customer_name} has no Tally ledger: set its Tally name in the Customer Master.`);
  // the invoice: the Route sheet's bill for this order, else the invoice on the complaint when it is a Tally bill number
  const bill = c.booking_order_uid
    ? await one<{ no: string }>(
        `select x.voucher_no as no from route_order_bill_order bo join route_order_bill x on x.id = bo.bill_id where bo.order_uid = $1 order by x.id desc limit 1`,
        [c.booking_order_uid],
      )
    : null;
  const against = bill?.no ?? (/^VD\//.test(c.invoice_no) ? c.invoice_no : null);

  const lines: VoucherLine[] = [];
  for (const l of c.items ?? []) {
    const p = await one<BillProduct>(
      `select rp.sku_no, rp.name, coalesce(nullif(trim(fp.tally_name), ''), rp.tally_item) as tally_item, rp.tally_ledger, rp.tally_unit,
              rp.pack_size, rp.gst_pct, rp.shelf_days, rp.stock_id, rp.sort
         from route_order_product rp left join fp_product fp on regexp_replace(fp.sku_code, '\\D', '', 'g') = rp.sku_no::text and fp.active = 1
        where rp.active and rp.sku_no::text = regexp_replace($1, '\\D', '', 'g') limit 1`,
      [l.sku],
    );
    if (!p || !p.tally_item || !p.tally_ledger || !p.tally_unit) {
      issues.push(`${l.name} has no Tally item, sales ledger or unit on the Route sheet's products.`);
      continue;
    }
    lines.push({ ...lineOf({ sku: l.sku, qty: l.qty, rate: l.unitPrice }, p), name: l.name, batch: PRIMARY_BATCH });
  }
  const state = party?.state ?? null;
  const interstate = !!state && state.trim().toLowerCase() !== COMPANY_STATE.toLowerCase();
  const reasons = [...new Set((c.items ?? []).map((l) => (l.issue ?? c.category).toUpperCase()))].join(", ");
  return {
    number: null, date: null,
    ledger: party?.ledger ?? "", party: party?.name ?? c.customer_name, state, interstate,
    buyer: { address: party?.address ?? null, gstin: party?.gstin ?? null, pincode: party?.pincode ?? null },
    against,
    narration: `REASON - ${reasons}, COMPLAINT NO.- ${c.complaint_no}${against ? `, INV.NO.- ${against}` : ""}`,
    lines,
    issues,
    ...totalsOf(lines, interstate),
  };
}

/** The Tally import file for these sales returns (each must have its number and date). */
export function salesReturnXml(returns: SalesReturn[]): string {
  return tallyXml(returns.map((r) => ({
    key: r.number!, partyId: null, partyName: r.party, ledger: r.ledger, routeName: null, channel: null, state: r.state,
    interstate: r.interstate, isMfs: false, part: null, buyer: r.buyer, consignee: null, lines: r.lines, orderUids: [], issues: [], warnings: [],
    taxable: r.taxable, cgst: r.cgst, sgst: r.sgst, igst: r.igst, roundoff: r.roundoff, total: r.total,
    voucherNo: r.number!, voucherDate: r.date!,
  })), undefined, returns.map((r) => ({ kind: "Sales Return" as const, against: r.against, narration: r.narration })));
}

/** The returns' value as the apps and the approval show it: the voucher total (rounded, as Tally books it). */
export const returnValue = (r: SalesReturn) => r2(r.total);

/**
 * Marks sales returns whose SR number now shows in the Tally copy as booked, and closes their complaints. Run after
 * each Tally sync; safe to run any time.
 */
export async function matchReturnsInTally(): Promise<number> {
  const rows = await query<{ id: string }>(
    `update cn_complaint c set sr_in_tally_at = now()
      where c.cn_number like 'SR/%' and c.sr_in_tally_at is null
        and exists (select 1 from tally_voucher v where v.type = 'Sales Return' and v.number = c.cn_number)
      returning c.id`,
  );
  for (const r of rows) {
    await query(
      `with done as (
         update cn_complaint set stage = 'closed', stage_on = current_date, outcome = 'cn_issued', closed_by = 'Tally', closed_on = current_date,
                closure_remark = coalesce(closure_remark, 'Sales return booked in Tally')
          where id = $1 and stage = 'posted' returning id)
       insert into cn_event (complaint_id, by_name, action, remark) select id, 'Tally', 'Sales return found in Tally - complaint closed', null from done`,
      [r.id],
    );
  }
  return rows.length;
}

export interface IssuedReturn {
  id: string;
  complaintNo: string;
  customer: string;
  source: string;
  number: string;
  date: string;
  value: number;
  against: string | null;
  xmlAt: string | null;
  inTallyAt: string | null;
  sr: SalesReturn;
}

/** Issued sales returns (numbered, made from the products), newest first: waiting for Tally, downloaded, or booked. */
export async function issuedReturns(f: { state?: "new" | "downloaded" | "in_tally" | null; from?: string | null; to?: string | null } = {}): Promise<IssuedReturn[]> {
  const where = [`c.sales_return is not null`, `c.cn_number like 'SR/%'`];
  const params: unknown[] = [];
  if (f.state === "new") where.push(`c.sr_xml_at is null and c.sr_in_tally_at is null`);
  if (f.state === "downloaded") where.push(`c.sr_xml_at is not null and c.sr_in_tally_at is null`);
  if (f.state === "in_tally") where.push(`c.sr_in_tally_at is not null`);
  if (f.from) { params.push(f.from); where.push(`c.cn_date >= $${params.length}::date`); }
  if (f.to) { params.push(f.to); where.push(`c.cn_date <= $${params.length}::date`); }
  return query<IssuedReturn>(
    `select c.id, c.complaint_no as "complaintNo", c.customer_name as customer, c.source, c.cn_number as number, to_char(c.cn_date, 'YYYY-MM-DD') as date,
            c.cn_value::float as value, c.sales_return->>'against' as against, c.sr_xml_at::text as "xmlAt", c.sr_in_tally_at::text as "inTallyAt",
            c.sales_return as sr
       from cn_complaint c where ${where.join(" and ")}
      order by c.cn_date desc, c.cn_number desc limit 500`,
    params,
  );
}

/** The Tally file for these complaints' sales returns, and marks them downloaded. */
export async function returnsFile(ids: string[]): Promise<{ xml: string; count: number } | null> {
  const ok = ids.filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  if (!ok.length) return null;
  const rows = await query<{ id: string; sr: SalesReturn }>(
    `select id, sales_return as sr from cn_complaint where id = any($1::uuid[]) and sales_return is not null and cn_number like 'SR/%' order by cn_number`,
    [ok],
  );
  const ready = rows.filter((r) => r.sr.number && r.sr.date && r.sr.ledger && r.sr.lines.length);
  if (!ready.length) return null;
  const xml = salesReturnXml(ready.map((r) => r.sr));
  await query(`update cn_complaint set sr_xml_at = now() where id = any($1::uuid[])`, [ready.map((r) => r.id)]);
  return { xml, count: ready.length };
}
