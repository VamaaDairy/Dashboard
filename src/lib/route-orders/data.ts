import "server-only";
import { one, query, tx } from "@/lib/db";
import { packOf } from "@/lib/distributor/packs";
import { addDays, balanced, buildDrafts, PRIMARY_BATCH, withBatches, type Bill, type BillInputLine, type BillParty, type BillProduct, type DraftBill } from "./calc";
import { groupChain, namesUsed, type LedgerMaster, type MasterSet } from "./tally-masters";

export const CHANNELS = ["GT", "MFS", "Institutional", "ATP", "Bulk", "Online", "Other"] as const;

export const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
export const validDate = (d: string | undefined) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) ? d : todayIst());

/** "26-27" for a date in that financial year. */
export const fyOf = (ymd: string) => {
  const y = Number(ymd.slice(2, 4)), m = Number(ymd.slice(5, 7));
  const start = m >= 4 ? y : (y + 99) % 100;
  return `${String(start).padStart(2, "0")}-${String((start + 1) % 100).padStart(2, "0")}`;
};

export interface RouteRow { id: number; name: string; sort: number }
export const listRoutes = () => query<RouteRow>(`select id, name, sort from route_order_route where active order by sort`);

// ---------------------------------------------------------------- the day's order lines

export interface DayLine extends BillInputLine {
  orderId: number;
  status: string;
  firmUid: string;
  retail: boolean;
  /** supplied by the company, so we bill it (a retailer's order on a distributor is the distributor's to bill) */
  ours: boolean;
  amount: number;
  voucherNo: string | null;
  party: (BillParty & { route_id: number | null }) | null;
  product: (BillProduct & { category: string; weight_kg: number }) | null;
  /** the day it was ordered (India time) and the day it goes out, YYYY-MM-DD */
  orderDate: string;
  deliveryDate: string;
  /** on a trip on the Dispatch page: no longer changed from the sheet */
  onTrip: boolean;
  /** MIS has sent it to Logistics: fixed, nobody changes it */
  sent: boolean;
  /** what the pack and a piece are called (Product Master): CRT / BOX ..., PCS / JAR ...; packUnit null when sold by the piece */
  packUnit: string | null;
  baseUnit: string;
}

/** Which of an order's two dates a day's sheet goes by. */
export type DateBy = "delivery" | "order";
export const readDateBy = (v: string | undefined): DateBy => (v === "order" ? "order" : "delivery");
const DELIVERY_DAY = `coalesce(b.delivery_date, (b.booking_time at time zone 'Asia/Kolkata')::date + 1)`;
const ORDER_DAY = `(b.booking_time at time zone 'Asia/Kolkata')::date`;

const KEY = (sql: string) => `regexp_replace(lower(${sql}), '[^a-z0-9]', '', 'g')`;

const PARTY_OF_FIRM = `left join lateral (
    select x.* from route_order_party x
    where x.active and (x.firm_uid = f.uid or x.name_key = ${KEY("f.name")})
    order by (x.firm_uid is not distinct from f.uid) desc limit 1
  ) pt on true`;

const PRODUCT_OF_SKU = `left join route_order_product rp on rp.active and rp.sku_no::text = regexp_replace(p.sku_code, '\\D', '', 'g')`;

/**
 * Every order line for [date], cancelled ones aside: all trade orders, whoever placed them. By default the day is the
 * delivery date (the day the goods go out); with by = "order", the day they were ordered.
 */
export async function dayLines(date: string, by: DateBy = "delivery"): Promise<DayLine[]> {
  const rows = await query<Omit<DayLine, "packUnit" | "baseUnit"> & { primaryUnit: unknown; secondaryUnits: unknown }>(
    `select b.uid as "orderUid", b.order_id as "orderId", b.status, f.uid as "firmUid", f.name as "firmName",
            to_char(${ORDER_DAY}, 'YYYY-MM-DD') as "orderDate", to_char(${DELIVERY_DAY}, 'YYYY-MM-DD') as "deliveryDate",
            exists (select 1 from dist_trip_stop ts where ts.order_uid = b.uid) as "onTrip",
            exists (select 1 from route_order_sent rs where rs.order_uid = b.uid) as sent,
            (b.app_kind = 'retailer' or coalesce(ch.channel_code, '') = 'RT') as retail,
            -- the company's channel is CMP (level 1); CO kept for older data
            (sup.uid is null or coalesce(sc.channel_code, '') in ('CMP', 'CO') or coalesce(sc.level, 9) <= 1) as ours,
            p.sku_code as sku, p.sku_name as "skuName", p.primary_unit as "primaryUnit", p.secondary_units as "secondaryUnits", i.quantity::float as qty, i.selling_price::float as rate, i.total_cost::float as amount,
            r.name as "routeName", bill.voucher_no as "voucherNo",
            -- the Tally names are the masters' (Customer Master, Product Master), the route sheet's where those have none
            -- a customer not on the route sheet is billed from the Customer Master when it has a Tally name (no route)
            case when pt.id is not null
                   then to_jsonb(pt) || jsonb_build_object('tally_ledger', coalesce(nullif(trim(f.tally_name), ''), pt.tally_ledger))
                 when coalesce(trim(f.tally_name), '') <> ''
                   then jsonb_build_object('id', null, 'name', f.name, 'tally_ledger', trim(f.tally_name), 'state', f.state_state,
                          'channel', case upper(coalesce(ch.channel, '')) when 'MFS' then 'MFS' when 'INSTITUTION' then 'Institutional' else 'GT' end,
                          'consolidated', false, 'review_note', null,
                          'buyer_address', f.address, 'buyer_gstin', nullif(trim(f.gstin), ''), 'buyer_pincode', f.pincode,
                          'consignee_name', f.name, 'consignee_address', f.address, 'consignee_state', f.state_state,
                          'consignee_pincode', f.pincode, 'consignee_gstin', nullif(trim(f.gstin), ''))
            end as party,
            case when rp.id is null then null
                 else to_jsonb(rp) || jsonb_build_object('tally_item', coalesce(nullif(trim(p.tally_name), ''), rp.tally_item)) end as product
     from fp_booking_order b
     join fp_firm f on f.uid = b.from_firm_uid
     left join fp_channel ch on ch.uid = f.channel_uid
     left join fp_firm sup on sup.uid = b.to_firm_uid
     left join fp_channel sc on sc.uid = sup.channel_uid
     join fp_booking_order_item i on i.booking_order_uid = b.uid
     join fp_product p on p.uid = i.product_uid
     ${PARTY_OF_FIRM}
     left join route_order_route r on r.id = pt.route_id
     ${PRODUCT_OF_SKU}
     left join lateral (
       select string_agg(x.voucher_no, ', ' order by x.id) as voucher_no
       from route_order_bill_order bo join route_order_bill x on x.id = bo.bill_id where bo.order_uid = b.uid
     ) bill on true
     where (b.app_kind is not null or b.order_type = 'PRIMARY')
       -- the day the goods go out: the delivery date the order was placed for (db/098), else the day after it was booked;
       -- or the day it was ordered
       and ${by === "order" ? ORDER_DAY : DELIVERY_DAY} = $1::date
       and lower(b.status) not in ('cancelled', 'rejected')
     order by i.order_item_number`,
    [date],
  );
  return rows.map(({ primaryUnit, secondaryUnits, ...l }) => {
    const pack = packOf(primaryUnit, secondaryUnits);
    const base = typeof primaryUnit === "string" && primaryUnit.trim() ? primaryUnit.trim().toUpperCase() : "PCS";
    return { ...l, packUnit: pack?.unit ?? null, baseUnit: pack?.base ?? base };
  });
}

export type BuyerFilter = "all" | "distributors" | "retailers" | (typeof CHANNELS)[number];

export function filterLines(lines: DayLine[], f: { buyer?: string; route?: string; confirmed?: boolean }) {
  return lines.filter((l) => {
    if (f.confirmed && l.status.toLowerCase() !== "confirmed") return false;
    if (f.buyer === "distributors" && l.retail) return false;
    if (f.buyer === "retailers" && !l.retail) return false;
    if (f.buyer && !["all", "distributors", "retailers"].includes(f.buyer) && (l.party?.channel ?? "") !== f.buyer) return false;
    if (f.route === "none" && l.party?.route_id) return false;
    if (f.route && f.route !== "all" && f.route !== "none" && String(l.party?.route_id ?? "") !== f.route) return false;
    return true;
  });
}

// ---------------------------------------------------------------- bills

export interface BillingDay {
  ready: DraftBill[];
  blocked: DraftBill[];
  /** the plant's orders for the day MIS hasn't sent to Logistics yet: billed once they are fixed */
  notFixedOrders: number;
  otherSupplierOrders: number;
}

/**
 * A day's sales invoices: the fixed orders (sent by MIS to Logistics) going out that delivery day, one bill per
 * customer. A bill whose party or sales ledger Tally doesn't have is held back, so one import of the file makes every
 * bill in it.
 */
export async function billingDay(date: string): Promise<BillingDay> {
  const lines = await dayLines(date, "delivery");
  const uniq = (ls: DayLine[]) => new Set(ls.map((l) => l.orderUid)).size;
  const open = lines.filter((l) => !l.voucherNo);
  const batches = await dayBatches(date);
  const drafts = buildDrafts(open.filter((l) => l.ours && l.sent)).map((d) => withBatches(d, addDays(date, -1), batches.get(d.key)));
  await checkInTally(drafts);
  return {
    ready: drafts.filter((d) => !d.issues.length),
    blocked: drafts.filter((d) => d.issues.length),
    notFixedOrders: uniq(open.filter((l) => l.ours && !l.sent)),
    otherSupplierOrders: uniq(lines.filter((l) => !l.ours)),
  };
}

/** Holds back a bill whose party or sales ledger isn't in Tally (our copy of it); flags a stock item Tally hasn't sold yet. */
async function checkInTally(drafts: DraftBill[]) {
  // Tally matches a name whatever its case and extra spaces ("Gaia Dahi  Bucket 15 Kg")
  const norm = (n: string) => n.replace(/\s+/g, " ").trim().toLowerCase();
  const NORM = (col: string) => `lower(trim(regexp_replace(${col}, '\\s+', ' ', 'g')))`;
  const ledgers = [...new Set(drafts.flatMap((d) => [d.ledger, ...d.lines.map((l) => l.ledger)]).filter(Boolean).map(norm))];
  const items = [...new Set(drafts.flatMap((d) => d.lines.map((l) => norm(l.item))))];
  if (!ledgers.length) return;
  const [known, sold, any] = await Promise.all([
    query<{ name: string }>(`select distinct ${NORM("name")} as name from tally_ledger where ${NORM("name")} = any($1::text[])`, [ledgers]),
    query<{ name: string }>(`select distinct ${NORM("item")} as name from tally_voucher_item where ${NORM("item")} = any($1::text[])`, [items]),
    one<{ n: number }>(`select count(*)::int as n from tally_ledger`),
  ]);
  if (!any?.n) return; // no copy of Tally to check against
  const hasLedger = new Set(known.map((k) => k.name));
  const hasItem = new Set(sold.map((k) => k.name));
  for (const d of drafts) {
    if (d.ledger && !hasLedger.has(norm(d.ledger))) d.issues.push(`Tally has no ledger "${d.ledger}": create it in Tally or fix the Tally name`);
    for (const l of d.lines) {
      if (l.ledger && !hasLedger.has(norm(l.ledger))) d.issues.push(`Tally has no sales ledger "${l.ledger}"`);
      if (!hasItem.has(norm(l.item))) d.warnings.push(`Tally hasn't sold "${l.item}" before: check the stock item exists`);
    }
    d.issues = [...new Set(d.issues)];
    d.warnings = [...new Set(d.warnings)];
  }
}

export interface IssuedBill {
  id: number;
  voucher_no: string;
  voucher_date: string;
  party_name: string;
  ledger: string;
  route_name: string | null;
  channel: string | null;
  taxable: number;
  tax: number;
  roundoff: number;
  total: number;
  status: string;
  exported_at: Date | null;
  created_by: string;
  created_at: Date;
  data: Bill;
}

export const billsOf = (date: string) =>
  query<IssuedBill>(
    `select id, voucher_no, to_char(voucher_date, 'YYYY-MM-DD') as voucher_date, party_name, ledger, route_name, channel, taxable, tax, roundoff, total, status, exported_at, created_by, created_at, data
     from route_order_bill where order_date = $1 order by id`,
    [date],
  );

/**
 * The next free bill number of the financial year: after our own last bill, and after the highest VD/<fy>/<n> sales
 * voucher Tally already has (from our copy of Tally), so bills made here never reuse a number Tally holds.
 */
export async function nextVoucherNo(voucherDate: string): Promise<number> {
  const fy = fyOf(voucherDate);
  const r = await one<{ next_no: number | null; tally_max: number | null }>(
    `select (select next_no from route_order_series where fy = $1) as next_no,
            (select max((regexp_match(number, '^VD/' || $1 || '/(\\d+)$'))[1]::int) from tally_voucher where number like 'VD/' || $1 || '/%') as tally_max`,
    [fy],
  );
  return Math.max(r?.next_no ?? 1, (r?.tally_max ?? 0) + 1);
}

/** Bill numbers in [numbers] that Tally already has (our copy of it). */
export async function numbersInTally(numbers: string[]): Promise<string[]> {
  if (!numbers.length) return [];
  const rows = await query<{ number: string }>(`select distinct number from tally_voucher where number = any($1::text[])`, [numbers]);
  return rows.map((r) => r.number);
}

export type IssueResult = { ok: true; count: number; first: string; last: string } | { ok: false; error: string };

/**
 * Makes the ready bills for delivery day [date], dated [voucherDate] (the day they are loaded and billed), numbered from [startNo], and marks their orders invoiced. Each line
 * goes on the batch typed for it on the Batch numbers tab, or on Primary Batch (no stock is taken from the stock app).
 */
export async function issueBills(date: string, startNo: number, who: string, voucherDate: string): Promise<IssueResult> {
  if (voucherDate > date) return { ok: false, error: "The invoice date can't be after the delivery date." };
  const fy = fyOf(voucherDate);
  return tx(async (c): Promise<IssueResult> => {
    await c.query(`select pg_advisory_xact_lock(hashtext('route_order_bill'))`);
    const { ready } = await billingDay(date);
    if (!ready.length) return { ok: false, error: "No bills are ready for this date." };
    const batches = await dayBatches(date);
    // never a number Tally already has: the import would clash with an existing bill
    const wanted = ready.map((_, i) => `VD/${fy}/${startNo + i}`);
    const taken = await numbersInTally(wanted);
    if (taken.length) {
      return { ok: false, error: `Tally already has bill ${taken[0]}${taken.length > 1 ? ` and ${taken.length - 1} more of these numbers` : ""}. Start from ${await nextVoucherNo(voucherDate)} or later. Nothing was made.` };
    }
    let no = startNo;
    let first = "", last = "";
    for (const draft of ready) {
      const b = withBatches(draft, voucherDate, batches.get(draft.key));
      if (!balanced(b)) return { ok: false, error: `${b.partyName}: the bill doesn't balance, nothing was made.` };
      const voucherNo = `VD/${fy}/${no}`;
      const bill: Bill = { ...b, voucherNo, voucherDate };
      const clash = await c.query(`select 1 from route_order_bill where voucher_no = $1`, [voucherNo]);
      if (clash.rowCount) return { ok: false, error: `Bill number ${voucherNo} is already used. Nothing was made.` };
      const { rows } = await c.query<{ id: number }>(
        `insert into route_order_bill (voucher_no, voucher_date, order_date, party_id, ledger, party_name, route_name, channel, taxable, tax, roundoff, total, data, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning id`,
        [voucherNo, voucherDate, date, b.partyId, b.ledger, b.part ? `${b.partyName} (${b.part === "MILK" ? "Milk" : "Other"})` : b.partyName, b.routeName, b.channel, b.taxable, b.cgst + b.sgst + b.igst, b.roundoff, b.total, JSON.stringify(bill), who],
      );
      for (const uid of b.orderUids) {
        await c.query(`insert into route_order_bill_order (order_uid, bill_id) values ($1, $2)`, [uid, rows[0].id]);
        await c.query(
          `update fp_booking_order set invoice_quantity = total_quantity, updated_at = now(),
             invoice_number = (select string_agg(x.voucher_no, ', ' order by x.id) from route_order_bill_order bo join route_order_bill x on x.id = bo.bill_id where bo.order_uid = $1)
           where uid = $1`,
          [uid],
        );
      }
      first ||= voucherNo;
      last = voucherNo;
      no++;
    }
    await c.query(
      `insert into route_order_series (fy, next_no) values ($1, $2) on conflict (fy) do update set next_no = excluded.next_no`,
      [fy, no],
    );
    await c.query(
      `insert into master_audit (actor, slug, record_id, action, summary) values ($1, 'routeOrderBill', $2, 'create', $3)`,
      [who, date, `Made ${no - startNo} bills for ${date}: ${first} to ${last}`],
    );
    return { ok: true, count: no - startNo, first, last };
  });
}

/**
 * Cancels a bill and frees its orders to be billed again. A stockist's order can be on two bills (milk and the rest);
 * those go together, so the order can be billed again whole. Numbers aren't reused.
 */
export async function cancelBill(id: number, who: string): Promise<{ error: string } | { cancelled: string[] }> {
  return tx(async (c) => {
    const { rows: ids } = await c.query<{ id: number }>(
      `select id from route_order_bill where id = $1
       union
       select other.bill_id from route_order_bill_order mine join route_order_bill_order other on other.order_uid = mine.order_uid where mine.bill_id = $1`,
      [id],
    );
    const { rows } = await c.query<{ id: number; voucher_no: string }>(
      `select id, voucher_no from route_order_bill where id = any($1::int[]) and status = 'issued' order by id for update`,
      [ids.map((r) => r.id)],
    );
    if (!rows.length) return { error: "That bill is already cancelled." };
    const billIds = rows.map((r) => r.id);
    const { rows: orders } = await c.query<{ order_uid: string }>(`select distinct order_uid from route_order_bill_order where bill_id = any($1::int[])`, [billIds]);
    await c.query(`update route_order_bill set status = 'cancelled', cancelled_by = $2, cancelled_at = now() where id = any($1::int[])`, [billIds, who]);
    await c.query(`delete from route_order_bill_order where bill_id = any($1::int[])`, [billIds]);
    await c.query(`update fp_booking_order set invoice_number = null, invoice_quantity = null, updated_at = now() where uid = any($1::uuid[])`, [orders.map((o) => o.order_uid)]);
    const cancelled = rows.map((r) => r.voucher_no);
    await c.query(`insert into master_audit (actor, slug, record_id, action, summary) values ($1, 'routeOrderBill', $2, 'update', $3)`, [who, String(id), `Cancelled bill ${cancelled.join(", ")}`]);
    return { cancelled };
  });
}

/** The day's live bills for the Tally file, marked as downloaded. */
export async function billsForExport(date: string): Promise<Bill[]> {
  const rows = await query<{ data: Bill }>(`update route_order_bill set exported_at = now() where order_date = $1 and status = 'issued' returning data`, [date]);
  return rows.map((r) => r.data).sort((a, b) => a.voucherNo.localeCompare(b.voucherNo, undefined, { numeric: true }));
}

/** The masters the day's live bills name, as our copy of Tally has them (for the masters import file; not marked downloaded). */
export async function mastersForDay(date: string): Promise<MasterSet | null> {
  const rows = await query<{ data: Bill }>(`select data from route_order_bill where order_date = $1 and status = 'issued'`, [date]);
  if (!rows.length) return null;
  const used = namesUsed(rows.map((r) => r.data));
  const ledgerNames = [...used.parties, ...used.sales, ...used.taxes, ...(used.roundoff ? ["Roundoff"] : [])];
  const [ledgers, groups, items] = await Promise.all([
    query<{ name: string; parent: string | null; mailing_name: string | null; address: string | null; state: string | null; pincode: string | null;
            country: string | null; gstin: string | null; gst_type: string | null; pan: string | null }>(
      `select name, parent, mailing_name, address, state, pincode, country, gstin, gst_type, pan from tally_ledger where lower(name) = any($1::text[])`,
      [ledgerNames.map((n) => n.toLowerCase())],
    ),
    query<{ name: string; parent: string | null }>(`select name, parent from tally_group`),
    query<{ name: string; parent: string | null }>(`select name, parent from tally_name where kind = 'item' and lower(name) = any($1::text[])`,
      [[...used.items.keys()].map((n) => n.toLowerCase())]),
  ]);
  const byName = new Map(ledgers.map((l) => [l.name.toLowerCase(), l]));
  const master = (name: string): LedgerMaster => {
    const l = byName.get(name.toLowerCase());
    return { name, parent: l?.parent ?? null, mailingName: l?.mailing_name ?? null, address: l?.address ?? null, state: l?.state ?? null,
      pincode: l?.pincode ?? null, country: l?.country ?? null, gstin: l?.gstin ?? null, gstType: l?.gst_type ?? null, pan: l?.pan ?? null };
  };
  const parties = used.parties.map(master), taxes = used.taxes.map(master);
  const others = [...used.sales, ...(used.roundoff ? ["Roundoff"] : [])].map(master);
  const parentOf = new Map(groups.map((g) => [g.name, g.parent]));
  const unitOf = new Map(items.map((i) => [i.name.toLowerCase(), i.parent]));
  const itemList = [...used.items].map(([name, unit]) => ({ name, unit: unitOf.get(name.toLowerCase()) || unit }));
  return {
    groups: groupChain([...parties, ...others, ...taxes].map((l) => l.parent), parentOf),
    parties, others, taxes, items: itemList, units: [...new Set(itemList.map((i) => i.unit))],
  };
}

// ---------------------------------------------------------------- customers and products

export interface PartyRow extends BillParty {
  route_id: number | null;
  route: string | null;
  /** the stop on its route the trips keep; null: by road */
  stop_no: number | null;
  group_name: string | null;
  firm_uid: string | null;
  firm: string | null;
  active: boolean;
}

export const listParties = () =>
  query<PartyRow>(
    `select pt.*, r.name as route, f.name as firm
     from route_order_party pt left join route_order_route r on r.id = pt.route_id left join fp_firm f on f.uid = pt.firm_uid
     order by r.sort nulls last, pt.stop_no nulls last, pt.name`,
  );

export interface ProductRow extends BillProduct { id: number; category: string; weight_kg: number; active: boolean }
export const listProducts = () => query<ProductRow>(`select * from route_order_product order by sort, name`);

/** Firms that have ordered in the last 90 days and aren't matched to a customer. */
export const unmatchedFirms = () =>
  query<{ uid: string; name: string; code: string; city: string | null; orders: number }>(
    `select f.uid, f.name, f.firm_code as code, f.city, count(*)::int as orders
     from fp_booking_order b join fp_firm f on f.uid = b.from_firm_uid
     ${PARTY_OF_FIRM}
     where pt.id is null and (b.app_kind is not null or b.order_type = 'PRIMARY') and b.booking_time > now() - interval '90 days'
     group by f.uid order by orders desc, f.name`,
  );

/** Products ordered in the last 90 days whose SKU isn't in the product master. */
export const unmatchedSkus = () =>
  query<{ sku: string; name: string; orders: number }>(
    `select p.sku_code as sku, p.sku_name as name, count(*)::int as orders
     from fp_booking_order_item i join fp_booking_order b on b.uid = i.booking_order_uid join fp_product p on p.uid = i.product_uid
     ${PRODUCT_OF_SKU}
     where rp.id is null and (b.app_kind is not null or b.order_type = 'PRIMARY') and b.booking_time > now() - interval '90 days'
     group by 1, 2 order by orders desc`,
  );

// ---------------------------------------------------------------- batch numbers typed before billing

/** The day's typed batch numbers: bill key -> Tally item -> batch. */
export async function dayBatches(date: string): Promise<Map<string, Map<string, string>>> {
  const rows = await query<{ bill_key: string; item: string; batch: string }>(
    `select bill_key, item, batch from route_order_batch where delivery_date = $1`, [date]);
  const out = new Map<string, Map<string, string>>();
  for (const r of rows) {
    if (!out.has(r.bill_key)) out.set(r.bill_key, new Map());
    out.get(r.bill_key)!.set(r.item, r.batch);
  }
  return out;
}

/** Sets the batch of one bill line, or of the same item on several bills; blank or "Primary Batch" puts them back on Primary Batch. */
export async function saveBatches(date: string, rows: Array<{ key: string; item: string }>, batch: string, who: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const b = batch.replace(/\s+/g, " ").trim();
  if (b.length > 50) return { ok: false, error: "A batch number is at most 50 characters." };
  if (!rows.length) return { ok: true };
  const keys = rows.map((r) => r.key), items = rows.map((r) => r.item);
  if (!b || b.toLowerCase() === PRIMARY_BATCH.toLowerCase()) {
    await query(`delete from route_order_batch where delivery_date = $1 and (bill_key, item) in (select * from unnest($2::text[], $3::text[]))`, [date, keys, items]);
  } else {
    await query(
      `insert into route_order_batch (delivery_date, bill_key, item, batch, updated_by)
       select $1, k, i, $4, $5 from unnest($2::text[], $3::text[]) as x(k, i)
       on conflict (delivery_date, bill_key, item) do update set batch = excluded.batch, updated_by = excluded.updated_by, updated_at = now()`,
      [date, keys, items, b, who],
    );
  }
  return { ok: true };
}

/** Batch numbers Tally sold lately, per item, newest first: offered as you type. */
export async function recentBatches(items: string[]): Promise<Map<string, string[]>> {
  if (!items.length) return new Map();
  const rows = await query<{ item: string; batches: string[] }>(
    `select lower(trim(i.item)) as item, (array_agg(i.batch order by i.last desc))[1:8] as batches
       from (select it.item, it.batch, max(v.date) as last from tally_voucher_item it join tally_voucher v on v.id = it.voucher_id
              where v.date >= current_date - 30 and it.batch is not null and lower(it.batch) <> 'primary batch'
                and lower(trim(it.item)) = any($1::text[])
              group by 1, 2) i
      group by 1`,
    [items.map((i) => i.trim().toLowerCase())],
  );
  return new Map(rows.map((r) => [r.item, r.batches]));
}
