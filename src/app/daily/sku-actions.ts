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
  date: string, rows: { pack_type_id: string; cases: string; loose_pcs: string; bulk_batch_id?: string | null; materials: MaterialLine[] }[],
): Promise<Result> {
  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Pick a date");
    const scenario = await activeScenarioId();
    await tx(async (client) => {
      for (const r of rows) {
        // the pack-type and the SKU it belongs to: pack-type carries pcs/case, batch letters and packing cost;
        // the SKU carries the name, bulk product and shelf life
        const pt = await client.query<{ sku_id: string; name: string; pack_name: string | null; pcs_per_case: number; pack_rate_per_pc: string | null; cases_only: boolean; made_outside: boolean; bulk_product_id: string | null; batch_product: string | null; batch_size: string | null; shelf_life_days: number | null }>(
          `select t.sku_id, s.name, case when (select count(*) from sku_pack_type t2 where t2.sku_id = s.id) > 1 then t.name end as pack_name, t.pcs_per_case, t.pack_rate_per_pc, t.cases_only, t.made_outside,
                  s.bulk_product_id, t.batch_product, t.batch_size, s.shelf_life_days
             from sku_pack_type t join sku s on s.id = t.sku_id
            where t.id = $1 and t.scenario_id = $2`, [r.pack_type_id, scenario]);
        const row = pt.rows[0];
        if (!row) throw new Error("A pack-type in the list no longer exists - reload the page");
        const name = row.pack_name ? `${row.name} (${row.pack_name})` : row.name;
        const packRate = row.pack_rate_per_pc == null ? null : Number(row.pack_rate_per_pc);
        const cases = amount(r.cases, `${name}: cases`);
        const loose = amount(r.loose_pcs, `${name}: loose pieces`);
        if (row.cases_only && loose > 0) throw new Error(`${name} is counted in whole boxes only - enter the number of boxes, no loose pieces`);
        if (row.cases_only && !Number.isInteger(cases)) throw new Error(`${name}: enter a whole number of boxes`);

        // the batch it was packed from: required once its bulk product (or, unlinked, any product) has a batch to pick;
        // a pack-type made outside (UHT) has none of ours - its batches are entered separately
        let batch: string | null = null;
        if ((cases > 0 || loose > 0) && !row.made_outside) {
          const product = row.bulk_product_id;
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

        await client.query(`delete from sku_pack_material where pack_type_id = $1 and day = $2`, [r.pack_type_id, date]);
        let materials = r.materials ?? [];
        if (materials.length === 0 && (cases > 0 || loose > 0) && packRate !== null) {
          // a pack-type with a packing rate per piece: one line, pieces x rate
          materials = rateMaterial(packRate, cases * row.pcs_per_case + loose)
            .map((m) => ({ packaging_id: null, name: m.name, qty: String(m.qty), unit: m.unit, price: String(m.price) }));
        } else if (materials.length === 0 && (cases > 0 || loose > 0)) {
          const list = await client.query<{ packaging_id: string; name: string; unit: "kg" | "pcs"; qty: number; per: "pc" | "case"; rate: number | null; pcs_per_case: number }>(
            `select i.packaging_id, o.name,
                    case when coalesce(u.value_text, u.computed_text) = 'kg' then 'kg' else 'pcs' end as unit,
                    i.qty::float8 as qty, i.per, r.value_num::float8 as rate, t.pcs_per_case
               from sku_packing_item i join sku_pack_type t on t.id = i.pack_type_id join cost_object o on o.id = i.packaging_id
               left join field_def fu on fu.class_id = o.class_id and fu.key = 'unit'
               left join field_value u on u.object_id = o.id and u.field_def_id = fu.id
               left join field_def fr on fr.class_id = o.class_id and fr.key = 'rate'
               left join field_value r on r.object_id = o.id and r.field_def_id = fr.id
              where i.pack_type_id = $1 order by i.sort_order`, [r.pack_type_id]);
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
            `insert into sku_pack_material (scenario_id, sku_id, pack_type_id, day, packaging_id, name, qty, unit, price, sort_order)
             select $1, $2, $3, $4, o.id, $6, $7, $8, $9, $10
               from (select 1) x left join cost_object o on o.id = $5::uuid and o.scenario_id = $1`,
            [scenario, row.sku_id, r.pack_type_id, date, m.packaging_id || null, item, qty, unit, price, order++],
          );
        }

        if (cases === 0 && loose === 0) {
          await client.query(`delete from sku_pack_day where pack_type_id = $1 and day = $2`, [r.pack_type_id, date]);
          continue;
        }
        // our batch number for this pack-type's packing of the day (db/145); a number once given is kept as printed
        const no = row.made_outside ? null : batchNo(date, row.batch_product, row.batch_size);
        const shelf = row.shelf_life_days ?? null;
        await client.query(
          `insert into sku_pack_day (scenario_id, sku_id, pack_type_id, day, cases, loose_pcs, bulk_batch_id, batch_no, shelf_days, ubd)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           on conflict (pack_type_id, day) do update set sku_id = excluded.sku_id, cases = excluded.cases, loose_pcs = excluded.loose_pcs, bulk_batch_id = excluded.bulk_batch_id,
             batch_no = coalesce(sku_pack_day.batch_no, excluded.batch_no),
             shelf_days = case when sku_pack_day.batch_no is null then excluded.shelf_days else sku_pack_day.shelf_days end,
             ubd = case when sku_pack_day.batch_no is null then excluded.ubd else sku_pack_day.ubd end`,
          [scenario, row.sku_id, r.pack_type_id, date, cases, loose, batch, no, shelf, no ? ubdOf(date, shelf) : null],
        );
      }
    });
    revalidatePath("/daily", "layout");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function slugCode(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

/** A SKU's own fields (shared by all its pack-types): the bulk product it is filled from, how much bulk one base
 * piece holds, and whether the SKU is on the list. Pack sizes and batch letters live on the pack-types. */
export async function saveSkuLink(
  id: string, v: { bulk_product_id: string; bulk_qty_per_pc: string; is_active: boolean },
): Promise<Result> {
  try {
    const scenario = await activeScenarioId();
    const perPc = String(v.bulk_qty_per_pc ?? "").trim() === "" ? null : amount(v.bulk_qty_per_pc, "Quantity per piece");
    const bulk = v.bulk_product_id || null;
    if (bulk) {
      const ok = await query(`select 1 from bulk_product where id = $1 and scenario_id = $2`, [bulk, scenario]);
      if (!ok.length) throw new Error("That bulk product no longer exists - reload the page");
    }
    await query(
      `update sku set bulk_product_id = $2, bulk_qty_per_pc = $3, is_active = $4 where id = $1 and scenario_id = $5`,
      [id, bulk, perPc, v.is_active, scenario]);
    revalidatePath("/daily", "layout");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Adds a new SKU (one base product that is counted as one thing), under a bulk product.
 * It starts with a single pack-type ("Single", 1 piece) carrying the SKU's own packing fields;
 * more pack-types (e.g. "Box of 6") are added with savePackType, each with its own batch code.
 */
export async function createSku(
  v: { name: string; category?: string; bulk_product_id?: string; pcs_per_case?: string; case_unit?: string },
): Promise<Result> {
  try {
    const scenario = await activeScenarioId();
    const name = String(v.name ?? "").trim();
    if (!name) throw new Error("Give the SKU a name");
    const code = slugCode(name);
    if (!/^[a-z][a-z0-9_]*$/.test(code)) throw new Error("Use a name that starts with a letter");
    const taken = await query(`select 1 from sku where scenario_id = $1 and code = $2`, [scenario, code]);
    if (taken.length) throw new Error(`A SKU "${name}" already exists`);
    const bulk = v.bulk_product_id || null;
    if (bulk) {
      const ok = await query(`select 1 from bulk_product where id = $1 and scenario_id = $2`, [bulk, scenario]);
      if (!ok.length) throw new Error("That bulk product no longer exists - reload the page");
    }
    const category = String(v.category ?? "").trim() || name;
    const pcs = v.pcs_per_case ? amount(v.pcs_per_case, "Pieces per case") : 1;
    if (!Number.isInteger(pcs) || pcs < 1) throw new Error("Pieces per case must be a whole number, at least 1");
    const caseUnit = String(v.case_unit ?? "").trim() || "PCS";
    await tx(async (client) => {
      // its first pack-type ("Single") is made with it by the database (db/162)
      await client.query(
        `insert into sku (scenario_id, code, name, category, case_unit, pcs_per_case, bulk_product_id, is_active, sort_order)
         values ($1, $2, $3, $4, $5, $6, $7, true, (select coalesce(max(sort_order), 0) + 1 from sku where scenario_id = $1))`,
        [scenario, code, name, category, caseUnit, pcs, bulk]);
    });
    revalidatePath("/daily", "layout");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Adds or edits one pack-type of a SKU - how a base product is sold (Single = 1 piece, Box of 6 = 6 pieces).
 * Each pack-type has its own batch code, pieces-per-case and packing cost; sales and stock roll up to the one SKU
 * by multiplying packed units by `pieces`, so a box of 6 counts as 6 base pieces.
 */
export async function savePackType(
  skuId: string,
  v: {
    id?: string; name: string; pieces: string; pcs_per_case?: string; case_unit?: string;
    batch_product?: string; batch_size?: string; pack_rate_per_pc?: string;
    cases_only?: boolean; made_outside?: boolean; master_sku_no?: string; is_active?: boolean;
  },
): Promise<Result> {
  try {
    const scenario = await activeScenarioId();
    const sku = await query(`select 1 from sku where id = $1 and scenario_id = $2`, [skuId, scenario]);
    if (!sku.length) throw new Error("That SKU no longer exists - reload the page");
    const name = String(v.name ?? "").trim();
    if (!name) throw new Error("Give the pack-type a name (e.g. Single, Box of 6)");
    const pieces = amount(v.pieces, "Pieces per sold unit");
    if (!(pieces > 0)) throw new Error("Pieces per sold unit must be more than 0 (1 for a single, 6 for a box of 6)");
    const pcs = v.pcs_per_case ? amount(v.pcs_per_case, "Pieces per case") : 1;
    if (!Number.isInteger(pcs) || pcs < 1) throw new Error("Pieces per case must be a whole number, at least 1");
    const caseUnit = String(v.case_unit ?? "").trim() || "PCS";
    const packRate = String(v.pack_rate_per_pc ?? "").trim() === "" ? null : amount(v.pack_rate_per_pc, "Packing cost per piece");
    const master = String(v.master_sku_no ?? "").trim() === "" ? null : amount(v.master_sku_no, "Recibo sale code");
    // batch letters: both or neither, and no other pack-type may share the same pair
    const bp = batchLetter(v.batch_product, "Batch product letter");
    const bs = batchLetter(v.batch_size, "Batch size letter");
    if (Boolean(bp) !== Boolean(bs)) throw new Error("Give both batch letters (product and size), or neither");
    if (bp && bs) {
      const other = await query<{ name: string }>(
        `select s.name || case when t.name = 'Single' then '' else ' (' || t.name || ')' end as name from sku_pack_type t join sku s on s.id = t.sku_id where t.scenario_id = $1 and t.batch_product = $2 and t.batch_size = $3 and t.id <> coalesce($4, '00000000-0000-0000-0000-000000000000'::uuid) limit 1`,
        [scenario, bp, bs, v.id || null]);
      if (other.length) throw new Error(`${other[0].name} already has batch letters ${bp} ... ${bs}. Pick another size letter so batch numbers never clash`);
    }
    if (v.id) {
      await query(
        `update sku_pack_type set name = $3, pieces = $4, pcs_per_case = $5, case_unit = $6, batch_product = $7, batch_size = $8,
                pack_rate_per_pc = $9, cases_only = coalesce($10::boolean, cases_only), made_outside = coalesce($11::boolean, made_outside),
                master_sku_no = $12, is_active = coalesce($13::boolean, is_active)
          where id = $1 and sku_id = $2 and scenario_id = $14`,
        [v.id, skuId, name, pieces, pcs, caseUnit, bp, bs, packRate, v.cases_only ?? null, v.made_outside ?? null, master, v.is_active ?? null, scenario]);
    } else {
      await query(
        `insert into sku_pack_type (scenario_id, sku_id, name, pieces, pcs_per_case, case_unit, batch_product, batch_size,
                                    pack_rate_per_pc, cases_only, made_outside, master_sku_no, is_active, sort_order)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10, false), coalesce($11, false), $12, true,
                 (select coalesce(max(sort_order), -1) + 1 from sku_pack_type where sku_id = $2))`,
        [scenario, skuId, name, pieces, pcs, caseUnit, bp, bs, packRate, v.cases_only ?? null, v.made_outside ?? null, master]);
    }
    revalidatePath("/daily", "layout");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Removes a pack-type. Refused once it has been packed on any day, so printed batch numbers stay valid. */
export async function deletePackType(id: string): Promise<Result> {
  try {
    const scenario = await activeScenarioId();
    const used = await query(`select 1 from sku_pack_day where pack_type_id = $1 limit 1`, [id]);
    if (used.length) throw new Error("This pack-type has already been packed on a day - deactivate it instead of deleting");
    const others = await query(`select 1 from sku_pack_type t join sku_pack_type o on o.sku_id = t.sku_id and o.id <> t.id where t.id = $1 limit 1`, [id]);
    if (!others.length) throw new Error("A SKU needs at least one pack-type - switch the SKU off instead");
    await query(`delete from sku_pack_type where id = $1 and scenario_id = $2`, [id, scenario]);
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
  packTypeId: string, lines: { packaging_id: string; qty: string; per: string; basis?: string; factor?: string }[],
): Promise<Result> {
  try {
    const scenario = await activeScenarioId();
    const pt = await query<{ sku_id: string }>(`select sku_id from sku_pack_type where id = $1 and scenario_id = $2`, [packTypeId, scenario]);
    if (!pt.length) throw new Error("That pack-type no longer exists - reload the page");
    const skuId = pt[0].sku_id;
    await tx(async (client) => {
      await client.query(`delete from sku_packing_item where pack_type_id = $1`, [packTypeId]);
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
          `insert into sku_packing_item (sku_id, pack_type_id, packaging_id, qty, per, basis, factor, sort_order)
           select $1, $2, o.id, $4, $5, $6, $7, $8 from cost_object o where o.id = $3 and o.scenario_id = $9`,
          [skuId, packTypeId, l.packaging_id, qty, per, basis, factor, i, scenario]);
      }
    });
    revalidatePath("/daily", "layout");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
