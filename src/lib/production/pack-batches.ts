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
              s.code as sku_code, coalesce(s.master_sku_no::text, s.code) as label_code, s.name, s.case_unit, s.pcs_per_case,
              d.cases::float8 as cases, d.loose_pcs::float8 as loose_pcs, (d.cases * s.pcs_per_case + d.loose_pcs)::float8 as pieces,
              case when b.id is null then null
                   else p.name || ' · ' || to_char(b.batch_date, 'DD Mon') || coalesce(' · #' || b.batch_no, '') end as bulk,
              s.made_outside
         from sku_pack_day d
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
