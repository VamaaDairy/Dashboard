import "server-only";
import { query } from "@/lib/db";
import { labelOf, productLabels, type ProductLabel } from "@/lib/products/names";
import { activeScenarioId } from "@/lib/model/load";
import type { Basis } from "@/lib/production/packing";

/**
 * One pack-type's line on a day: one way a SKU is sold (Single, Box of 6), and what was packed into it that day.
 * A SKU with a single pack-type is one row, as before; a SKU sold both single and in a box is two rows that roll up
 * to the one SKU in stock and sales (each loose/case unit counts as `pieces` base pieces).
 */
export interface SkuDayRow {
  /** the pack-type this row is - the key the packing grid saves against */
  pack_type_id: string;
  /** the SKU it belongs to - stock and sales group by this */
  sku_id: string;
  code: string;
  /** the one product name (Product Master / D2C app) - or this list's own when the code clashes or is missing */
  name: string;
  /** which pack-type (Single, Box of 6) */
  pack_type_name: string;
  /** true when the SKU has more than one pack-type, so the pack-type name is worth showing */
  alt_packs: boolean;
  /** this pack-type's Recibo sale code, if it maps to one */
  master_sku_no: number | null;
  /** base pieces per packed unit: 1 for a single, 6 for a box of 6 */
  pieces: number;
  /** photo, SKU, name, pack qty and unit as every screen shows them */
  label: ProductLabel;
  category: string;
  case_unit: string;
  pcs_per_case: number;
  shelf_life_days: number | null;
  bulk_product_id: string | null;
  bulk_qty_per_pc: number | null;
  pack_rate_per_pc: number | null;   // ₹ packing cost per piece; replaces the packing list when set
  /** counted in whole cases only, no loose pieces (Peda: boxes of 20) */
  cases_only: boolean;
  /** made outside and bought in packed (UHT): no batch of ours to pick, its batches are entered separately */
  made_outside: boolean;
  is_active: boolean;
  saved: boolean;
  cases: number;
  loose_pcs: number;
  /** the bulk batch this day's packing came out of (none on days saved before batches were asked for) */
  bulk_batch_id: string | null;
  /** the pack-type's letters in our batch numbers (db/145) */
  batch_product: string | null;
  batch_size: string | null;
  /** this day's batch number, once saved */
  batch_no: string | null;
  ubd: string | null;
}

/** A bulk product's yield on a day, from its batch - what the SKUs are packed from. */
export interface BulkYield {
  bulk_product_id: string;
  name: string;
  unit: "kg" | "L";
  output_qty: number | null;   // null = batch saved, yield not entered yet
}

export interface SkuHistoryDay {
  day: string;
  skus: number;
  pcs: number;
  material: number;   // packing material ₹
}

/** Every SKU (inactive ones only if packed that day), in the stock app's order, with that day's packing. */
export async function getSkuDay(date: string): Promise<SkuDayRow[]> {
  const [rows, labels] = await Promise.all([getSkuDayRows(date), productLabels()]);
  return rows.map((r) => {
    // the Product Master product this SKU is (master_sku_no, db/110), else its own code
    const label = labelOf(labels, r.label_code ?? r.code, r.name);
    return { ...r, label_code: undefined, name: label.name, label, pieces: Number(r.pieces) };
  });
}

async function getSkuDayRows(date: string) {
  return query<Omit<SkuDayRow, "label"> & { label_code: string | null }>(
    `select t.id as pack_type_id, s.id as sku_id, s.code,
            coalesce(t.master_sku_no::text, s.master_sku_no::text, s.code) as label_code, s.name,
            t.name as pack_type_name, t.master_sku_no,
            ((select count(*) from sku_pack_type t2 where t2.sku_id = s.id) > 1) as alt_packs,
            t.pieces, s.category, t.case_unit, t.pcs_per_case, s.shelf_life_days,
            s.bulk_product_id, s.bulk_qty_per_pc, t.pack_rate_per_pc, t.cases_only, t.made_outside,
            (s.is_active and t.is_active) as is_active,
            t.batch_product, t.batch_size, d.batch_no, to_char(d.ubd, 'YYYY-MM-DD') as ubd,
            (d.id is not null) as saved, coalesce(d.cases, 0) as cases, coalesce(d.loose_pcs, 0) as loose_pcs, d.bulk_batch_id
       from sku s
       join sku_pack_type t on t.sku_id = s.id
       left join sku_pack_day d on d.pack_type_id = t.id and d.day = $2
      where s.scenario_id = $1 and ((s.is_active and t.is_active) or d.id is not null)
      order by s.sort_order, s.name, t.sort_order, t.name`,
    [await activeScenarioId(), date],
  );
}

/** Every bulk product with a batch on this date, and its yield. */
export async function getBulkYields(date: string): Promise<BulkYield[]> {
  return query<BulkYield>(
    `select p.id as bulk_product_id, p.name, p.unit, b.output_qty
       from bulk_batch b join bulk_product p on p.id = b.bulk_product_id
      where b.scenario_id = $1 and b.batch_date = $2
      order by p.sort_order, p.name`,
    [await activeScenarioId(), date],
  );
}

/** A batch packing can be entered against: one bulk product's batch of one day. */
export interface BatchChoice {
  id: string;
  bulk_product_id: string;
  product: string;
  unit: "kg" | "L";
  batch_date: string;
  batch_no: string | null;
  output_qty: number | null;
  /** bulk already packed out of it on other days (kg or L), so what is left can be shown */
  packed_elsewhere: number;
}

/**
 * The batches packing on `date` can come from: every bulk batch of the 14 days up to that day, newest first (and any
 * older batch that day's packing already names). One list; the page shows each SKU the ones of its own bulk product.
 */
export async function getBatchChoices(date: string): Promise<BatchChoice[]> {
  const scenario = await activeScenarioId();
  return query<BatchChoice>(
    `select b.id, b.bulk_product_id, p.name as product, p.unit, to_char(b.batch_date, 'YYYY-MM-DD') as batch_date, b.batch_no,
            b.output_qty::float as output_qty,
            coalesce((select sum((d.cases * t.pcs_per_case + d.loose_pcs) * t.pieces * coalesce(s.bulk_qty_per_pc, 0))
                        from sku_pack_day d join sku_pack_type t on t.id = d.pack_type_id join sku s on s.id = d.sku_id
                       where d.bulk_batch_id = b.id and d.day <> $2::date), 0)::float as packed_elsewhere
       from bulk_batch b join bulk_product p on p.id = b.bulk_product_id
      where b.scenario_id = $1
        and ((b.batch_date between $2::date - 14 and $2::date)
             or b.id in (select bulk_batch_id from sku_pack_day where scenario_id = $1 and day = $2::date and bulk_batch_id is not null))
      order by b.batch_date desc, p.sort_order, p.name`,
    [scenario, date],
  );
}

/** The most recent packing days, newest first. */
export async function getSkuHistory(limit = 30): Promise<SkuHistoryDay[]> {
  return query<SkuHistoryDay>(
    `with packed as (
       select d.day, count(distinct d.sku_id)::int as skus, sum((d.cases * t.pcs_per_case + d.loose_pcs) * t.pieces) as pcs
         from sku_pack_day d join sku_pack_type t on t.id = d.pack_type_id
        where d.scenario_id = $1 group by d.day
     ), material as (
       select day, sum(qty * price) as material from sku_pack_material where scenario_id = $1 group by day
     )
     select to_char(coalesce(p.day, m.day), 'YYYY-MM-DD') as day,
            coalesce(p.skus, 0) as skus, coalesce(p.pcs, 0) as pcs, coalesce(m.material, 0) as material
       from packed p full join material m on m.day = p.day
      order by coalesce(p.day, m.day) desc limit $2`,
    [await activeScenarioId(), limit],
  );
}

/** One packing-material line on a SKU's day. */
export interface PackMaterial {
  packaging_id: string | null;
  name: string;
  qty: number;
  unit: "kg" | "pcs";
  price: number;   // ₹ per kg or per piece
}

/** A Packaging master item, with the price it was last entered at (any SKU), else its master rate. */
export interface PackagingOption {
  id: string;
  name: string;
  unit: "kg" | "pcs";
  last_price: number | null;
}

/** Every pack-type's packing material on this date, by pack-type id. */
export async function getSkuMaterials(date: string): Promise<Record<string, PackMaterial[]>> {
  const rows = await query<PackMaterial & { sku_id: string }>(
    `select coalesce(pack_type_id::text, sku_id::text) as sku_id, packaging_id, name, qty, unit, price from sku_pack_material
      where scenario_id = $1 and day = $2 order by sku_id, sort_order, created_at`,
    [await activeScenarioId(), date],
  );
  return group(rows);
}

/**
 * For each SKU, the material lines from the last day before `date` that it
 * had any - offered as "same as last time" - with that day.
 */
export async function getLastSkuMaterials(date: string): Promise<Record<string, { day: string; lines: PackMaterial[] }>> {
  const rows = await query<PackMaterial & { sku_id: string; day: string }>(
    `select coalesce(m.pack_type_id::text, m.sku_id::text) as sku_id, to_char(m.day, 'YYYY-MM-DD') as day, m.packaging_id, m.name, m.qty, m.unit, m.price
       from sku_pack_material m
       join (select coalesce(pack_type_id::text, sku_id::text) as k, max(day) as day from sku_pack_material
              where scenario_id = $1 and day < $2 group by 1) l on l.k = coalesce(m.pack_type_id::text, m.sku_id::text) and l.day = m.day
      order by 1, m.sort_order, m.created_at`,
    [await activeScenarioId(), date],
  );
  const out: Record<string, { day: string; lines: PackMaterial[] }> = {};
  for (const r of rows) {
    const { sku_id, day, ...line } = r;
    (out[sku_id] ??= { day, lines: [] }).lines.push(line);
  }
  return out;
}

/** The Packaging master's active items, with the last price each was entered at. */
export async function getPackagingOptions(): Promise<PackagingOption[]> {
  return query<PackagingOption>(
    `select o.id, o.name,
            case when coalesce(u.value_text, u.computed_text) = 'kg' then 'kg' else 'pcs' end as unit,
            coalesce(
              (select m.price from sku_pack_material m where m.packaging_id = o.id
                order by m.day desc, m.created_at desc limit 1),
              r.value_num) as last_price
       from cost_object o
       join object_class c on c.id = o.class_id and c.code = 'packaging'
       left join field_def fu on fu.class_id = c.id and fu.key = 'unit'
       left join field_value u on u.object_id = o.id and u.field_def_id = fu.id
       left join field_def fr on fr.class_id = c.id and fr.key = 'rate'
       left join field_value r on r.object_id = o.id and r.field_def_id = fr.id
      where o.scenario_id = $1 and o.is_active
      order by o.sort_order, o.name`,
    [await activeScenarioId()],
  );
}

function group(rows: (PackMaterial & { sku_id: string })[]): Record<string, PackMaterial[]> {
  const out: Record<string, PackMaterial[]> = {};
  for (const { sku_id, ...line } of rows) (out[sku_id] ??= []).push(line);
  return out;
}

/** One line of a SKU's standing packing list, with the item's unit and current rate (incl. GST). */
export interface PackingListLine {
  packaging_id: string;
  name: string;
  unit: "kg" | "pcs";
  qty: number;           // per piece or per case, in the item's unit
  per: "pc" | "case";
  basis: Basis;          // how qty is worked out ...
  factor: number | null; // ... and the number it is worked out from (null for a plain quantity)
  rate: number | null;
}

/** Every pack-type's standing packing list, by pack-type id (falls back to SKU id for lines not yet moved). */
export async function getSkuPackingLists(): Promise<Record<string, PackingListLine[]>> {
  const rows = await query<PackingListLine & { sku_id: string }>(
    `select coalesce(i.pack_type_id::text, i.sku_id::text) as sku_id, i.packaging_id, o.name,
            case when coalesce(u.value_text, u.computed_text) = 'kg' then 'kg' else 'pcs' end as unit,
            i.qty, i.per, i.basis, i.factor, r.value_num as rate
       from sku_packing_item i
       join sku s on s.id = i.sku_id
       join cost_object o on o.id = i.packaging_id
       left join field_def fu on fu.class_id = o.class_id and fu.key = 'unit'
       left join field_value u on u.object_id = o.id and u.field_def_id = fu.id
       left join field_def fr on fr.class_id = o.class_id and fr.key = 'rate'
       left join field_value r on r.object_id = o.id and r.field_def_id = fr.id
      where s.scenario_id = $1
      order by 1, i.sort_order`,
    [await activeScenarioId()],
  );
  const out: Record<string, PackingListLine[]> = {};
  for (const { sku_id, ...l } of rows) (out[sku_id] ??= []).push({ ...l, qty: Number(l.qty), factor: l.factor === null ? null : Number(l.factor), rate: l.rate === null ? null : Number(l.rate) });
  return out;
}

/** A packing list saved against a bulk product, to be loaded onto a SKU. */
export interface PackTemplate {
  id: string;
  name: string;
  note: string | null;
  bulk_product_id: string | null;
  lines: { packaging_id: string; qty: number; per: "pc" | "case"; basis: Basis; factor: number | null }[];
}

export async function getPackTemplates(): Promise<PackTemplate[]> {
  const scenario = await activeScenarioId();
  const [templates, items] = await Promise.all([
    query<Omit<PackTemplate, "lines">>(
      `select id, name, note, bulk_product_id from pack_template where scenario_id = $1 order by sort_order, name`, [scenario]),
    query<PackTemplate["lines"][number] & { template_id: string }>(
      `select i.template_id, i.packaging_id, i.qty, i.per, i.basis, i.factor
         from pack_template_item i join pack_template t on t.id = i.template_id
        where t.scenario_id = $1 order by i.template_id, i.sort_order`, [scenario]),
  ]);
  return templates.map((t) => ({
    ...t,
    lines: items.filter((i) => i.template_id === t.id).map((l) => ({
      packaging_id: l.packaging_id, per: l.per, basis: l.basis, qty: Number(l.qty), factor: l.factor === null ? null : Number(l.factor),
    })),
  }));
}
