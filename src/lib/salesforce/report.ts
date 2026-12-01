import "server-only";
import { query } from "@/lib/db";
import { labelJoin } from "@/lib/products/label-sql";

/**
 * Sales, cut every way: by distributor, retailer, product, category, day, month, sales officer or who placed the order,
 * over a date range and any mix of filters. Counted on the order lines (not cancelled / rejected orders), so a product
 * or category cut adds up to the same total as a distributor cut. Retailer orders are sub-orders of their
 * distributor: the "Distributor" cut puts a retailer's order under the distributor that serves it.
 */

export const GROUPS = ["distributor", "retailer", "product", "category", "day", "month", "officer", "placedBy"] as const;
export type Group = (typeof GROUPS)[number];
export const GROUP_LABEL: Record<Group, string> = {
  distributor: "Distributor", retailer: "Retailer", product: "Product", category: "Category", day: "Day", month: "Month",
  officer: "Sales officer", placedBy: "Placed by",
};

export type Kind = "distributor" | "retailer" | "all";
export type PlacedBy = "officer" | "party" | "office";

export interface SalesFilter {
  from: string;
  to: string;
  kind: Kind;
  officer?: string | null;
  /** a distributor: its own orders and its retailers' */
  firm?: string | null;
  product?: string | null;
  category?: string | null;
  placedBy?: PlacedBy | null;
  /** only these customers (a chain's stores) */
  stores?: string[] | null;
}

export interface SalesRow { key: string; label: string; sub: string | null; orders: number; qty: number; value: number }
export interface SalesReport { rows: SalesRow[]; total: { orders: number; qty: number; value: number; lines: number } }

const RETAIL = `coalesce(upper(ch.channel_code) = 'RT', false)`;
const OFFICER = `(case when b.app_kind = 'salesman' and b.staff_uid is not null then b.staff_uid else f.sales_contact_uid end)`;
const DIST = `(case when ${RETAIL} then f.parent_firm_uid else f.uid end)`;
const PLACED = `(case when b.app_kind = 'salesman' then 'officer' when b.app_kind in ('distributor', 'retailer') then 'party' else 'office' end)`;

const KEY: Record<Group, { key: string; label: string; sub: string }> = {
  distributor: { key: `coalesce(${DIST}::text, '-')`, label: `coalesce(d.name, 'No distributor')`, sub: `d.firm_code` },
  retailer: { key: `f.uid::text`, label: `f.name`, sub: `coalesce(p.name, f.firm_code)` },
  product: { key: `pr.sku_code`, label: `coalesce(pl.name, pr.sku_name)`, sub: `pr.sku_code` },
  category: { key: `coalesce(nullif(trim(pr.category), ''), 'Other')`, label: `coalesce(nullif(trim(pr.category), ''), 'Other')`, sub: `null::text` },
  day: { key: `to_char(b.booking_time at time zone 'Asia/Kolkata', 'YYYY-MM-DD')`, label: `to_char(b.booking_time at time zone 'Asia/Kolkata', 'DD Mon YYYY, Dy')`, sub: `null::text` },
  month: { key: `to_char(b.booking_time at time zone 'Asia/Kolkata', 'YYYY-MM')`, label: `to_char(b.booking_time at time zone 'Asia/Kolkata', 'Mon YYYY')`, sub: `null::text` },
  officer: { key: `coalesce(${OFFICER}::text, '-')`, label: `coalesce(nullif(trim(concat_ws(' ', so.first_name, so.last_name)), ''), 'No sales officer')`, sub: `dg.designation` },
  placedBy: {
    key: PLACED,
    label: `case ${PLACED} when 'officer' then 'Sales officer (Salesforce app)' when 'party' then 'Party in its own app' else 'Office' end`,
    sub: `null::text`,
  },
};

const FROM = `fp_booking_order b
       join fp_firm f on f.uid = b.from_firm_uid
       left join fp_channel ch on ch.uid = f.channel_uid
       left join fp_firm p on p.uid = f.parent_firm_uid
       left join fp_firm d on d.uid = ${DIST}
       join fp_booking_order_item i on i.booking_order_uid = b.uid
       join fp_product pr on pr.uid = i.product_uid
       left join ${labelJoin("pr.sku_code")}
       left join fp_staff so on so.uid = ${OFFICER}
       left join fp_designation dg on dg.uid = so.designation_uid`;

export async function salesReport(f: SalesFilter, group: Group): Promise<SalesReport> {
  const params: unknown[] = [f.from, f.to];
  const where = [
    `b.booking_time >= ($1::date::timestamp at time zone 'Asia/Kolkata')`,
    `b.booking_time < (($2::date + 1)::timestamp at time zone 'Asia/Kolkata')`,
    `lower(coalesce(b.status, '')) not in ('cancelled', 'rejected')`,
  ];
  const add = (sql: (n: string) => string, v: unknown) => { params.push(v); where.push(sql(`$${params.length}`)); };
  if (f.kind === "distributor") where.push(`not ${RETAIL}`);
  if (f.kind === "retailer") where.push(RETAIL);
  if (f.officer && /^[0-9a-f-]{36}$/i.test(f.officer)) add((n) => `${OFFICER} = ${n}::uuid`, f.officer);
  if (f.firm && /^[0-9a-f-]{36}$/i.test(f.firm)) add((n) => `${DIST} = ${n}::uuid`, f.firm);
  if (f.product) add((n) => `pr.sku_code = ${n}`, f.product);
  if (f.category) add((n) => `coalesce(nullif(trim(pr.category), ''), 'Other') = ${n}`, f.category);
  if (f.placedBy) add((n) => `${PLACED} = ${n}`, f.placedBy);
  if (f.stores?.length) add((n) => `f.uid = any(${n}::uuid[])`, f.stores);
  const k = KEY[group];
  const [rows, totals] = await Promise.all([
    query<SalesRow>(
      `select ${k.key} as key, min(${k.label}) as label, min(${k.sub}) as sub,
              count(distinct b.uid)::int as orders, coalesce(sum(i.quantity), 0)::float as qty, coalesce(sum(i.total_cost), 0)::float as value
         from ${FROM}
        where ${where.join(" and ")}
        group by 1
        order by ${group === "day" || group === "month" ? "1 desc" : "value desc"}
        limit 1000`,
      params,
    ),
    query<SalesReport["total"]>(
      `select count(distinct b.uid)::int as orders, coalesce(sum(i.quantity), 0)::float as qty, coalesce(sum(i.total_cost), 0)::float as value, count(*)::int as lines
         from ${FROM} where ${where.join(" and ")}`,
      params,
    ),
  ]);
  return { rows: rows.map((r) => ({ ...r, value: Math.round(r.value * 100) / 100 })), total: totals[0] ?? { orders: 0, qty: 0, value: 0, lines: 0 } };
}

/** The pickers' choices: sales officers, distributors, categories, products. */
export async function salesChoices() {
  const [officers, firms, categories, products] = await Promise.all([
    query<{ uid: string; name: string }>(
      `select s.uid, trim(concat_ws(' ', s.first_name, s.last_name)) as name from fp_staff s
        where s.active = 1 and (exists (select 1 from fp_firm f where f.sales_contact_uid = s.uid and f.active = 1)
           or exists (select 1 from fp_booking_order b where b.app_kind = 'salesman' and b.staff_uid = s.uid))
        order by 2`),
    query<{ uid: string; name: string }>(
      `select f.uid, f.name from fp_firm f left join fp_channel ch on ch.uid = f.channel_uid
        where f.active = 1 and coalesce(upper(ch.channel_code), '') not in ('RT', 'CMP') order by f.name limit 2000`),
    query<{ name: string }>(`select distinct coalesce(nullif(trim(category), ''), 'Other') as name from fp_product where active = 1 order by 1`),
    query<{ sku: string; name: string }>(`select p.sku_code as sku, coalesce(pl.name, p.sku_name) as name from fp_product p left join ${labelJoin("p.sku_code")} where p.active = 1 order by 2`),
  ]);
  return { officers, firms, categories, products };
}
