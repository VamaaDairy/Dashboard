"use server";

import { revalidatePath } from "next/cache";
import { query, tx } from "@/lib/db";
import { activeScenarioId } from "@/lib/model/load";
import type { Result } from "@/app/tanks/actions";
import { BASIS_LABEL, qtyFromBasis, rateMaterial, standardMaterial, type Basis } from "@/lib/production/packing";
import { batchLetter, batchNo, ubdOf } from "@/lib/production/batch-code";

function amount(raw: string | number | null | undefined, label: string): number {
  const t = String(raw ?? "").replace(/,/g, "").trim();
  if (t === "") return 0;
  const v = Number(t);
  if (!Number.isFinite(v) || v < 0) throw new Error(`${label}: "${raw}" is not a valid number`);
  return v;
}

/** A packing-material line as the page sends it. */
export interface MaterialLine {
  packaging_id: string | null;
  name: string;
  qty: string;
  unit: string;
  price: string;
}

/**
 * Saves one day's SKU packing - the batch each SKU came from, full cases and loose pieces per SKU, and the packing
 * material that went into it. A SKU left at 0 wasn't packed that day and has no row; its material lines replace
 * whatever it had that day. A SKU packed with no material entered gets its standing packing list - quantity per
 * piece / per case times what was packed, at the Packaging master rate. A packed SKU must name its batch (one of its
 * bulk product's, when it has any in the 14 days up to the day); a SKU counted in whole cases takes no loose pieces.
 */
export async function saveSkuDay(
  date: string, rows: { sku_id: string; cases: string; loose_pcs: string; bulk_batch_id?: string | null; materials: MaterialLine[] }[],
): Promise<Result> {
  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Pick a date");
    const scenario = await activeScenarioId();
    await tx(async (client) => {
      for (const r of rows) {
        const sku = await client.query<{ name: string; pcs_per_case: number; pack_rate_per_pc: string | null; cases_only: boolean; made_outside: boolean; case_unit: string; bulk_product_id: string | null; batch_product: string | null; batch_size: string | null; shelf_life_days: number | null }>(
          `select name, pcs_per_case, pack_rate_per_pc, cases_only, made_outside, case_unit, bulk_product_id, batch_product, batch_size, shelf_life_days
             from sku where id = $1 and scenario_id = $2`, [r.sku_id, scenario]);
        const name = sku.rows[0]?.name;
        const packRate = sku.rows[0]?.pack_rate_per_pc == null ? null : Number(sku.rows[0].pack_rate_per_pc);
        if (!name) throw new Error("A SKU in the list no longer exists - reload the page");
        const cases = amount(r.cases, `${name}: cases`);
        const loose = amount(r.loose_pcs, `${name}: loose pieces`);
        if (sku.rows[0].cases_only && loose > 0) throw new Error(`${name} is counted in whole boxes only - enter the number of boxes, no loose pieces`);
        if (sku.rows[0].cases_only && !Number.isInteger(cases)) throw new Error(`${name}: enter a whole number of boxes`);

        // the batch it was packed from: required once its bulk product (or, unlinked, any product) has a batch to pick;
        // a SKU made outside (UHT) has none of ours - its batches are entered separately
        let batch: string | null = null;
        if ((cases > 0 || loose > 0) && !sku.rows[0].made_outside) {
          const product = sku.rows[0].bulk_product_id;
          if (r.bulk_batch_id) {
            const b = await client.query<{ bulk_product_id: string }>(
              `select bulk_product_id from bulk_batch where id = $1 and scenario_id = $2`, [r.bulk_batch_id, scenario]);
            if (!b.rows.length) throw new Error(`${name}: that batch no longer exists - reload the page`);
            if (product && b.rows[0].bulk_product_id !== product) throw new Error(`${name}: pick a batch of the bulk product it is filled from`);
            batch = r.bulk_batch_id;
          } else {
            const any = await client.query(
              `select 1 from bulk_batch where scenario_id = $1 and batch_date between $2::date - 14 and $2::date and ($3::uuid is null or bulk_product_id = $3) limit 1`,
              [scenario, date, product]);
            if (any.rows.length) throw new Error(`${name}: choose the batch it was packed from`);
          }
        }

        await client.query(`delete from sku_pack_material where sku_id = $1 and day = $2`, [r.sku_id, date]);
        let materials = r.materials ?? [];
        if (materials.length === 0 && (cases > 0 || loose > 0) && packRate !== null) {
          // a SKU with a packing rate per piece: one line, pieces x rate
          materials = rateMaterial(packRate, cases * sku.rows[0].pcs_per_case + loose)
            .map((m) => ({ packaging_id: null, name: m.name, qty: String(m.qty), unit: m.unit, price: String(m.price) }));
        } else if (materials.length === 0 && (cases > 0 || loose > 0)) {
          const list = await client.query<{ packaging_id: string; name: string; unit: "kg" | "pcs"; qty: number; per: "pc" | "case"; rate: number | null; pcs_per_case: number }>(
            `select i.packaging_id, o.name,
                    case when coalesce(u.value_text, u.computed_text) = 'kg' then 'kg' else 'pcs' end as unit,
                    i.qty::float8 as qty, i.per, r.value_num::float8 as rate, s.pcs_per_case
               from sku_packing_item i join sku s on s.id = i.sku_id join cost_object o on o.id = i.packaging_id
               left join field_def fu on fu.class_id = o.class_id and fu.key = 'unit'
               left join field_value u on u.object_id = o.id and u.field_def_id = fu.id
               left join field_def fr on fr.class_id = o.class_id and fr.key = 'rate'
               left join field_value r on r.object_id = o.id and r.field_def_id = fr.id
              where i.sku_id = $1 order by i.sort_order`, [r.sku_id]);
          const perCase = list.rows[0]?.pcs_per_case ?? 1;
          materials = standardMaterial(list.rows, cases * perCase + loose, cases)
            .map((m) => ({ packaging_id: m.packaging_id, name: m.name, qty: String(m.qty), unit: m.unit, price: String(m.price) }));
        }
        let order = 0;
        for (const m of materials) {
          const item = String(m.name ?? "").trim();
          const qty = amount(m.qty, `${name}: ${item || "packing material"} quantity`);
          if (!item && qty === 0) continue;
          if (!item) throw new Error(`${name}: give each packing material a name`);
          if (qty === 0) throw new Error(`${name}: enter how much ${item} was used`);
          const unit = m.unit === "kg" ? "kg" : "pcs";
          const price = amount(m.price, `${name}: ${item} price`);
          await client.query(
            `insert into sku_pack_material (scenario_id, sku_id, day, packaging_id, name, qty, unit, price, sort_order)
             select $1, $2, $3, o.id, $5, $6, $7, $8, $9
               from (select 1) x left join cost_object o on o.id = $4::uuid and o.scenario_id = $1`,
            [scenario, r.sku_id, date, m.packaging_id || null, item, qty, unit, price, order++],
          );
        }

        if (cases === 0 && loose === 0) {
          await client.query(`delete from sku_pack_day where sku_id = $1 and day = $2`, [r.sku_id, date]);
          continue;
        }
        // our batch number for this SKU's packing of the day (db/145); a number once given is kept as printed
        const s = sku.rows[0];
        const no = s.made_outside ? null : batchNo(date, s.batch_product, s.batch_size);
        const shelf = s.shelf_life_days ?? null;
        await client.query(
          `insert into sku_pack_day (scenario_id, sku_id, day, cases, loose_pcs, bulk_batch_id, batch_no, shelf_days, ubd)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           on conflict (sku_id, day) do update set cases = excluded.cases, loose_pcs = excluded.loose_pcs, bulk_batch_id = excluded.bulk_batch_id,
             batch_no = coalesce(sku_pack_day.batch_no, excluded.batch_no),
             shelf_days = case when sku_pack_day.batch_no is null then excluded.shelf_days else sku_pack_day.shelf_days end,
             ubd = case when sku_pack_day.batch_no is null then excluded.ubd else sku_pack_day.ubd end`,
          [scenario, r.sku_id, date, cases, loose, batch, no, shelf, no ? ubdOf(date, shelf) : null],
        );
      }
    });
    revalidatePath("/daily", "layout");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * A SKU's setup: pieces per case, whether it is counted in whole cases only, which bulk product fills it and how much
 * one piece holds, its packing cost per piece (blank = use the packing list), on the list or not.
 */
export async function saveSku(
  id: string,
  v: {
    pcs_per_case: string; cases_only?: boolean; made_outside?: boolean; bulk_product_id: string; bulk_qty_per_pc: string; pack_rate_per_pc: string; is_active: boolean;
    batch_product?: string; batch_size?: string;
  },
): Promise<Result> {
  try {
    const scenario = await activeScenarioId();
    const pcs = amount(v.pcs_per_case, "Pieces per case");
    if (!Number.isInteger(pcs) || pcs < 1) throw new Error("Pieces per case must be a whole number, at least 1");
    const perPc = String(v.bulk_qty_per_pc ?? "").trim() === "" ? null : amount(v.bulk_qty_per_pc, "Quantity per piece");
    const packRate = String(v.pack_rate_per_pc ?? "").trim() === "" ? null : amount(v.pack_rate_per_pc, "Packing cost per piece");
    const bulk = v.bulk_product_id || null;
    if (bulk) {
      const ok = await query(`select 1 from bulk_product where id = $1 and scenario_id = $2`, [bulk, scenario]);
      if (!ok.length) throw new Error("That bulk product no longer exists - reload the page");
    }
    // batch letters (db/145): both or neither, and no other SKU may have the same pair
    const letters = v.batch_product === undefined && v.batch_size === undefined;
    const bp = batchLetter(v.batch_product, "Batch product letter");
    const bs = batchLetter(v.batch_size, "Batch size letter");
    if (!letters && Boolean(bp) !== Boolean(bs)) throw new Error("Give both batch letters (product and size), or neither");
    if (bp && bs) {
      const other = await query<{ name: string }>(
        `select name from sku where scenario_id = $1 and batch_product = $2 and batch_size = $3 and id <> $4 limit 1`, [scenario, bp, bs, id]);
      if (other.length) throw new Error(`${other[0].name} already has batch letters ${bp} ... ${bs}. Pick another size letter so batch numbers never clash`);
    }
    await query(
      `update sku set pcs_per_case = $2, bulk_product_id = $3, bulk_qty_per_pc = $4, is_active = $5, pack_rate_per_pc = $7,
              cases_only = coalesce($8::boolean, cases_only), made_outside = coalesce($9::boolean, made_outside),
              batch_product = case when $10::boolean then batch_product else nullif($11, '') end,
              batch_size = case when $10::boolean then batch_size else nullif($12, '') end
        where id = $1 and scenario_id = $6`,
      [id, pcs, bulk, perPc, v.is_active, scenario, packRate, v.cases_only ?? null, v.made_outside ?? null, letters, bp, bs],
    );
    revalidatePath("/daily", "layout");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Sets a SKU's standing packing list: which packaging items go into it and how
 * much of each, per piece or per case. Days already saved keep their material.
 */
export async function saveSkuPacking(
  skuId: string, lines: { packaging_id: string; qty: string; per: string; basis?: string; factor?: string }[],
): Promise<Result> {
  try {
    const scenario = await activeScenarioId();
    const sku = await query(`select 1 from sku where id = $1 and scenario_id = $2`, [skuId, scenario]);
    if (!sku.length) throw new Error("That SKU no longer exists - reload the page");
    await tx(async (client) => {
      await client.query(`delete from sku_packing_item where sku_id = $1`, [skuId]);
      const seen = new Set<string>();
      for (const [i, l] of lines.entries()) {
        if (!l.packaging_id) continue;
        const per = l.per === "case" ? "case" : "pc";
        const key = `${l.packaging_id}|${per}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const basis: Basis = l.basis === "grams" || l.basis === "per_kg" || l.basis === "share" ? l.basis : "qty";
        // a worked-out line keeps its factor and the quantity follows from it
        const factor = basis === "qty" ? null : amount(l.factor ?? "", BASIS_LABEL[basis]);
        const qty = basis === "qty" ? amount(l.qty, "Quantity") : qtyFromBasis(basis, factor!);
        if (qty <= 0) continue;
        await client.query(
          `insert into sku_packing_item (sku_id, packaging_id, qty, per, basis, factor, sort_order)
           select $1, o.id, $3, $4, $5, $6, $7 from cost_object o where o.id = $2 and o.scenario_id = $8`,
          [skuId, l.packaging_id, qty, per, basis, factor, i, scenario]);
      }
    });
    revalidatePath("/daily", "layout");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
