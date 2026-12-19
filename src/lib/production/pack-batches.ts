import "server-only";
import { query } from "@/lib/db";
import { activeScenarioId } from "@/lib/model/load";
import { labelOf, productLabels, type ProductLabel } from "@/lib/products/names";

/** One batch we packed: one SKU on one day (db/145). */
export interface PackBatch {
  id: string;
  mfd: string;
  batch_no: string | null;
  ubd: string | null;
  shelf_days: number | null;
  sku_code: string;
  label: ProductLabel;
  case_unit: string;
  pcs_per_case: number;
  cases: number;
  loose_pcs: number;
  pieces: number;
  /** the bulk batch it was filled from */
  bulk: string | null;
  made_outside: boolean;
}

/**
 * Every SKU packed from `from` to `to`, newest day first; with `find`, only batch numbers (or SKU codes / names)
 * containing it, on any day.
 */
export async function packBatches(from: string, to: string, find?: string): Promise<PackBatch[]> {
  const f = (find ?? "").trim();
  const [rows, labels] = await Promise.all([
    query<Omit<PackBatch, "label"> & { name: string; label_code: string }>(
      `select d.id, to_char(d.day, 'YYYY-MM-DD') as mfd, d.batch_no, to_char(d.ubd, 'YYYY-MM-DD') as ubd, d.shelf_days,
              s.code as sku_code, coalesce(t.master_sku_no::text, s.master_sku_no::text, s.code) as label_code, s.name, t.case_unit, t.pcs_per_case,
              d.cases::float8 as cases, d.loose_pcs::float8 as loose_pcs, ((d.cases * t.pcs_per_case + d.loose_pcs) * t.pieces)::float8 as pieces,
              case when b.id is null then null
                   else p.name || ' · ' || to_char(b.batch_date, 'DD Mon') || coalesce(' · #' || b.batch_no, '') end as bulk,
              t.made_outside
         from sku_pack_day d
         join sku_pack_type t on t.id = d.pack_type_id
         join sku s on s.id = d.sku_id
         left join bulk_batch b on b.id = d.bulk_batch_id
         left join bulk_product p on p.id = b.bulk_product_id
        where d.scenario_id = $1 and (d.cases > 0 or d.loose_pcs > 0)
          and (case when $4 = '' then d.day between $2::date and $3::date
                    else d.batch_no ilike '%' || $4 || '%' or s.code = $4 or s.name ilike '%' || $4 || '%' end)
        order by d.day desc, s.sort_order, s.name
        limit 2000`,
      [await activeScenarioId(), from, to, f],
    ),
    productLabels(),
  ]);
  return rows.map(({ name, label_code, ...r }) => ({ ...r, label: labelOf(labels, label_code, name) }));
}

/** One SKU's stock: its in-date batches, nothing taken off for sales yet. */
export interface SkuStock {
  sku_code: string;
  label: ProductLabel;
  case_unit: string;
  pcs_per_case: number;
  pieces: number;
  batches: PackBatch[];
}

/**
 * Stock as the batches we packed: every confirmed (saved) packing of a SKU is a batch, counted in full until its UBD
 * passes - sales are not taken off yet. Batches without a UBD (no shelf life) count until 30 days after MFD.
 * With `expired`, batches past their UBD in the last 30 days are listed instead.
 */
export async function batchStock(today: string, expired = false): Promise<SkuStock[]> {
  const [rows, labels] = await Promise.all([
    query<Omit<PackBatch, "label"> & { name: string; label_code: string; sku_label: string }>(
      `select d.id, to_char(d.day, 'YYYY-MM-DD') as mfd, d.batch_no, to_char(d.ubd, 'YYYY-MM-DD') as ubd, d.shelf_days,
              s.code as sku_code, coalesce(t.master_sku_no::text, s.master_sku_no::text, s.code) as label_code, coalesce(s.master_sku_no::text, s.code) as sku_label, s.name, t.case_unit, t.pcs_per_case,
              d.cases::float8 as cases, d.loose_pcs::float8 as loose_pcs, ((d.cases * t.pcs_per_case + d.loose_pcs) * t.pieces)::float8 as pieces,
              case when b.id is null then null
                   else p.name || ' · ' || to_char(b.batch_date, 'DD Mon') || coalesce(' · #' || b.batch_no, '') end as bulk,
              t.made_outside
         from sku_pack_day d
         join sku_pack_type t on t.id = d.pack_type_id
         join sku s on s.id = d.sku_id
         left join bulk_batch b on b.id = d.bulk_batch_id
         left join bulk_product p on p.id = b.bulk_product_id
        where d.scenario_id = $1 and d.batch_no is not null and (d.cases > 0 or d.loose_pcs > 0) and d.day <= $2::date
          and (case when $3 then coalesce(d.ubd, d.day + 30) < $2::date and coalesce(d.ubd, d.day + 30) >= $2::date - 30
                    else coalesce(d.ubd, d.day + 30) >= $2::date end)
        order by s.sort_order, s.name, d.day, t.sort_order`,
      [await activeScenarioId(), today, expired],
    ),
    productLabels(),
  ]);
  const out = new Map<string, SkuStock>();
  for (const { name, label_code, sku_label, ...r } of rows) {
    const label = labelOf(labels, label_code, name);
    const sku = out.get(r.sku_code) ?? { sku_code: r.sku_code, label: labelOf(labels, sku_label, name), case_unit: r.case_unit, pcs_per_case: r.pcs_per_case, pieces: 0, batches: [] };
    sku.pieces += r.pieces;
    sku.batches.push({ ...r, label });
    out.set(r.sku_code, sku);
  }
  return [...out.values()];
}
