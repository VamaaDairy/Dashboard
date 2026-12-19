import "server-only";
import { query } from "@/lib/db";
import { activeScenarioId } from "@/lib/model/load";

export interface BulkProduct {
  id: string;
  code: string;
  name: string;
  unit: "kg" | "L";
  is_active: boolean;
  notes: string | null;
  /** Its standing ingredient list, from the product master, in order. */
  ingredients: { ingredient_id: string; name: string; unit: string; qty: number | null; qty_formula: string | null }[];
}

export interface IngredientOption {
  id: string;
  name: string;
  unit: string | null;   // from the ingredient's Unit field
}

export interface BatchIngredient {
  id: string;
  ingredient_id: string | null;
  name: string;
  qty: number;
  unit: string;
}

/** Milk one batch took from one tank: the litres, and the blend it left the tank at. */
export interface BatchMilk {
  id: string;
  tank_id: string;
  tank_name: string;
  litres: number;
  fat_pct: number | null;
  snf_pct: number | null;
  cost_per_litre: number | null;
  /** Lab test of this milk when it was taken out, if entered - a separate record from the tank's blend above. */
  test_fat_pct: number | null;
  test_snf_pct: number | null;
  test_clr: number | null;
  tested_by: string | null;
}

/** Milk one batch gave back to one tank. */
export interface BatchReturn {
  id: string;
  tank_id: string;
  tank_name: string;
  litres: number;
}

export interface Batch {
  id: string;
  batch_date: string;
  bulk_product_id: string;
  product_name: string;
  product_unit: "kg" | "L";
  batch_no: string | null;
  output_qty: number | null;
  milk_litre: number | null;
  milk_fat_pct: number | null;
  milk_snf_pct: number | null;
  labour_workers: number | null;
  labour_hours: number | null;
  labour_cost: number | null;
  milk_cost: number | null;
  notes: string | null;
  ingredients: BatchIngredient[];
  milk: BatchMilk[];
  /** milk put back into a tank, at the blend it was drawn at */
  returns: BatchReturn[];
  /** toned / cow milk only: the tank its output (yield) was put into, if any */
  output_tank_id: string | null;
}

export interface ProductionDaySummary {
  day: string;
  batches: number;
  complete: number;       // batches with every ingredient entered
  milk_litre: number;
  labour_hours: number;   // worker-hours
  labour_cost: number;
  output: { name: string; unit: string; qty: number }[];
  /** Lab test of the day's milk, weighted by the litres tested; null when nothing was tested. */
  lab_fat_pct: number | null;
  lab_snf_pct: number | null;
  lab_clr: number | null;
}

export async function getBulkProducts(): Promise<BulkProduct[]> {
  return query<BulkProduct>(
    `select p.id, p.code, p.name, p.unit, p.is_active, p.notes,
            coalesce(
              (select json_agg(json_build_object('ingredient_id', o.id, 'name', o.name, 'unit', bpi.unit,
                                                  'qty', bpi.qty, 'qty_formula', bpi.qty_formula)
                               order by bpi.sort_order, o.name)
                 from bulk_product_ingredient bpi join cost_object o on o.id = bpi.ingredient_id
                where bpi.bulk_product_id = p.id),
              '[]'::json) as ingredients
       from bulk_product p
      where p.scenario_id = $1
      order by p.sort_order, p.name`,
    [await activeScenarioId()],
  );
}

/** One pack-type of a SKU: how the base product is sold (Single = 1 piece, Box of 6 = 6 pieces). */
export interface MasterPackType {
  id: string;
  name: string;
  pieces: number;
  case_unit: string;
  pcs_per_case: number;
  batch_product: string | null;
  batch_size: string | null;
  pack_rate_per_pc: number | null;
  cases_only: boolean;
  made_outside: boolean;
  master_sku_no: number | null;
  is_active: boolean;
}

/** A SKU as the Product Master shows it: one base product (counted as one thing) with its pack-types. */
export interface MasterSku {
  id: string;
  code: string;
  name: string;
  bulk_product_id: string | null;
  is_active: boolean;
  pack_types: MasterPackType[];
}

/** Every SKU with its pack-types, for the Product Master. Grouped by bulk product in the UI. */
export async function getSkusWithPackTypes(): Promise<MasterSku[]> {
  return query<MasterSku>(
    `select s.id, s.code, s.name, s.bulk_product_id, s.is_active,
            coalesce(
              (select json_agg(json_build_object(
                        'id', t.id, 'name', t.name, 'pieces', t.pieces, 'case_unit', t.case_unit,
                        'pcs_per_case', t.pcs_per_case, 'batch_product', t.batch_product, 'batch_size', t.batch_size,
                        'pack_rate_per_pc', t.pack_rate_per_pc, 'cases_only', t.cases_only, 'made_outside', t.made_outside,
                        'master_sku_no', t.master_sku_no, 'is_active', t.is_active)
                        order by t.sort_order, t.name)
                 from sku_pack_type t where t.sku_id = s.id),
              '[]'::json) as pack_types
       from sku s
      where s.scenario_id = $1
      order by s.sort_order, s.name`,
    [await activeScenarioId()],
  );
}

/** The active Ingredients from the cost model, with their unit, for the batch form. */
export async function getIngredientOptions(): Promise<IngredientOption[]> {
  return query<IngredientOption>(
    `select o.id, o.name, coalesce(fv.value_text, fv.computed_text) as unit
       from cost_object o
       join object_class c on c.id = o.class_id and c.code = 'ingredient'
       left join field_def fd on fd.class_id = c.id and fd.key = 'unit'
       left join field_value fv on fv.object_id = o.id and fv.field_def_id = fd.id
      where o.scenario_id = $1 and o.is_active
      order by o.sort_order, o.name`,
    [await activeScenarioId()],
  );
}

/** Every batch on one date, in the order entered, with its ingredients. */
export async function getBatches(date: string): Promise<Batch[]> {
  const scenario = await activeScenarioId();
  const batches = await query<Omit<Batch, "ingredients" | "milk" | "returns" | "output_tank_id">>(
    `select b.id, to_char(b.batch_date, 'YYYY-MM-DD') as batch_date, b.bulk_product_id,
            p.name as product_name, p.unit as product_unit, b.batch_no, b.output_qty,
            b.milk_litre, b.milk_fat_pct, b.milk_snf_pct,
            b.labour_workers, b.labour_hours, b.labour_cost, b.milk_cost, b.notes
       from bulk_batch b join bulk_product p on p.id = b.bulk_product_id
      where b.scenario_id = $1 and b.batch_date = $2::date
      order by b.created_at, b.id`,
    [scenario, date],
  );
  if (!batches.length) return [];
  const lines = await query<BatchIngredient & { batch_id: string }>(
    `select id, batch_id, ingredient_id, name, qty, unit from bulk_batch_ingredient
      where batch_id = any($1) order by sort_order, name`,
    [batches.map((b) => b.id)],
  );
  const milk = await query<BatchMilk & { batch_id: string }>(
    `select m.id, m.bulk_batch_id as batch_id, m.tank_id, t.name as tank_name, m.qty_litre as litres,
            m.fat_pct, m.snf_pct, m.cost_per_litre,
            x.fat_pct as test_fat_pct, x.snf_pct as test_snf_pct, x.clr as test_clr, x.entered_by as tested_by
       from tank_movement m join tank t on t.id = m.tank_id
       left join production_milk_test x on x.batch_id = m.bulk_batch_id and x.tank_id = m.tank_id
      where m.bulk_batch_id = any($1) and m.direction = 'out' order by t.sort_order, m.created_at, m.id`,
    [batches.map((b) => b.id)],
  );
  const ins = await query<BatchReturn & { batch_id: string; source: string }>(
    `select m.id, m.bulk_batch_id as batch_id, m.tank_id, t.name as tank_name, m.qty_litre as litres, m.source
       from tank_movement m join tank t on t.id = m.tank_id
      where m.bulk_batch_id = any($1) and m.direction = 'in' order by t.sort_order, m.created_at, m.id`,
    [batches.map((b) => b.id)],
  );
  const returns = ins.filter((m) => m.source === "production_return");
  return batches.map((b) => ({
    ...b,
    ingredients: lines.filter((l) => l.batch_id === b.id),
    milk: milk.filter((m) => m.batch_id === b.id),
    returns: returns.filter((m) => m.batch_id === b.id),
    output_tank_id: ins.find((m) => m.batch_id === b.id && m.source === "production_output")?.tank_id ?? null,
  }));
}

// SQL twin of batchComplete() for batch b: milk, or any ingredient line (a 0 counts).
const COMPLETE = `(coalesce(b.milk_litre, 0) > 0 or exists (select 1 from bulk_batch_ingredient l where l.batch_id = b.id))`;

/** The most recent production days, newest first, for the history list. */
export async function getProductionDays(limit = 30): Promise<ProductionDaySummary[]> {
  const rows = await query<{
    day: string; batches: number; complete: number; milk_litre: number; labour_hours: number; labour_cost: number;
    name: string; unit: string; qty: number;
  }>(
    `with days as (
       select distinct batch_date from bulk_batch where scenario_id = $1
        order by batch_date desc limit $2
     )
     select to_char(b.batch_date, 'YYYY-MM-DD') as day,
            count(*) over (partition by b.batch_date)::int as batches,
            count(*) filter (where ${COMPLETE}) over (partition by b.batch_date)::int as complete,
            sum(coalesce(b.milk_litre, 0)) over (partition by b.batch_date) as milk_litre,
            sum(coalesce(b.labour_workers, 1) * coalesce(b.labour_hours, 0)) over (partition by b.batch_date) as labour_hours,
            sum(coalesce(b.labour_cost, 0)) over (partition by b.batch_date) as labour_cost,
            p.name, p.unit, coalesce(b.output_qty, 0) as qty
       from bulk_batch b
       join days d on d.batch_date = b.batch_date
       join bulk_product p on p.id = b.bulk_product_id
      where b.scenario_id = $1
      order by b.batch_date desc, p.sort_order, p.name`,
    [await activeScenarioId(), limit],
  );

  const byDay = new Map<string, ProductionDaySummary>();
  for (const r of rows) {
    let d = byDay.get(r.day);
    if (!d) {
      d = { day: r.day, batches: r.batches, complete: r.complete, milk_litre: r.milk_litre, labour_hours: r.labour_hours, labour_cost: r.labour_cost, output: [],
            lab_fat_pct: null, lab_snf_pct: null, lab_clr: null };
      byDay.set(r.day, d);
    }
    const o = d.output.find((x) => x.name === r.name);
    if (o) o.qty += r.qty;
    else d.output.push({ name: r.name, unit: r.unit, qty: r.qty });
  }
  if (byDay.size) {
    const lab = await query<{ day: string; fat: number | null; snf: number | null; clr: number | null }>(
      `select to_char(b.batch_date, 'YYYY-MM-DD') as day,
              sum(m.qty_litre * x.fat_pct) / nullif(sum(m.qty_litre) filter (where x.fat_pct is not null), 0) as fat,
              sum(m.qty_litre * x.snf_pct) / nullif(sum(m.qty_litre) filter (where x.snf_pct is not null), 0) as snf,
              sum(m.qty_litre * x.clr) / nullif(sum(m.qty_litre) filter (where x.clr is not null), 0) as clr
         from production_milk_test x
         join bulk_batch b on b.id = x.batch_id
         join tank_movement m on m.bulk_batch_id = x.batch_id and m.tank_id = x.tank_id and m.direction = 'out'
        where b.scenario_id = $1 and b.batch_date = any($2::date[])
        group by b.batch_date`,
      [await activeScenarioId(), [...byDay.keys()]],
    );
    for (const l of lab) {
      const d = byDay.get(l.day);
      if (d) Object.assign(d, { lab_fat_pct: l.fat, lab_snf_pct: l.snf, lab_clr: l.clr });
    }
  }
  return [...byDay.values()];
}
