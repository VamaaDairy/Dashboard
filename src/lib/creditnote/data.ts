import { query, one } from "@/lib/db";
import { activeScenarioId } from "@/lib/model/load";
import { labelOf, labelText, productLabels, type ProductLabel } from "@/lib/products/names";

export type CreditStatus = "pending" | "approved" | "rejected";

export interface CreditItem {
  id: string;
  material_name: string;
  reason: string | null;
  mfd: string | null;
  ubd: string | null;
  return_unit: string;
  pcs_per_case: number;
  sku_code: string | null;
  claim_qty: number | null;
  approved_qty: number | null;
  quality_remark: string | null;
}

export interface CreditNote {
  id: string;
  challan_no: string;
  challan_date: string;
  customer_name: string;
  contact_no: string | null;
  address: string | null;
  checked_by: string | null;
  vehicle_no: string | null;
  dispatch_challan_no: string | null;
  dispatch_date: string | null;
  team_name: string | null;
  status: CreditStatus;
  approved_by: string | null;
  approved_on: string | null;
  decision_note: string | null;
  created_by: string | null;
  created_at: string;
  items: CreditItem[];
}

const COLUMNS = `n.id, n.challan_no, to_char(n.challan_date, 'YYYY-MM-DD') as challan_date, n.customer_name, n.contact_no,
  n.address, n.checked_by, n.vehicle_no, n.dispatch_challan_no, to_char(n.dispatch_date, 'YYYY-MM-DD') as dispatch_date,
  n.team_name, n.status, n.approved_by, to_char(n.approved_on, 'YYYY-MM-DD') as approved_on, n.decision_note, n.created_by,
  n.created_at::text as created_at,
  coalesce((select json_agg(json_build_object(
      'id', i.id, 'material_name', i.material_name, 'reason', i.reason, 'mfd', to_char(i.mfd, 'YYYY-MM-DD'), 'ubd', to_char(i.ubd, 'YYYY-MM-DD'),
      'return_unit', i.return_unit, 'pcs_per_case', i.pcs_per_case, 'sku_code', i.sku_code, 'claim_qty', i.claim_qty::float8, 'approved_qty', i.approved_qty::float8,
      'quality_remark', i.quality_remark) order by i.position)
    from credit_note_item i where i.credit_note_id = n.id), '[]'::json) as items`;

export const listCreditNotes = () =>
  query<CreditNote>(`select ${COLUMNS} from credit_note n order by n.challan_date desc, n.created_at desc`);

export const getCreditNote = (id: string) =>
  /^[0-9a-f-]{36}$/i.test(id)
    ? one<CreditNote>(`select ${COLUMNS} from credit_note n where n.id = $1`, [id])
    : Promise.resolve(null);

export interface SkuOption {
  code: string;
  /** What gets written on the note: "1042 · Gaia Maxx UHT · 110 ml" (SKU, the one product name, pack size). */
  name: string;
  /** The SKU list's own name (older notes were written with it). */
  raw: string;
  label: ProductLabel;
  category: string; case_unit: string; pcs_per_case: number;
}

/**
 * Every way a SKU is packed, each with its own case size (Shrikhand single: 12 a case, box: 6), plus the old rows of
 * SKUs joined into another one, so a note written with the old name still reads. `active` for what can be picked now.
 */
export const PACK_OPTIONS_SQL = `
  select case when t.sort_order = 0 then s.code else coalesce(t.master_sku_no::text, s.code || '-' || t.sort_order) end as code,
         coalesce(t.master_sku_no::text, s.master_sku_no::text, s.code) as label_code,
         s.name || case when t.sort_order > 0 then ' (' || t.name || ')' else '' end as name,
         s.category, t.case_unit, t.pcs_per_case * t.pieces::int as pcs_per_case, s.is_active and t.is_active as active, s.sort_order, t.sort_order as pack_order
    from sku s join sku_pack_type t on t.sku_id = s.id where s.scenario_id = $1
  union all
  select s.code, coalesce(s.master_sku_no::text, s.code), s.name, s.category, s.case_unit, s.pcs_per_case, false, s.sort_order, 0
    from sku s where s.scenario_id = $1 and not exists (select 1 from sku_pack_type t where t.sku_id = s.id)`;

/** The SKU list (active ones, in the stock app's order) - what the item name is picked from. */
export async function listSkuOptions(): Promise<SkuOption[]> {
  return withLabels(await query<Omit<SkuOption, "label" | "raw">>(
    `select code, label_code, name, category, case_unit, pcs_per_case from (${PACK_OPTIONS_SQL}) x where active order by sort_order, name, pack_order`,
    [await activeScenarioId()],
  ));
}

/** SKU rows with the one product name: `name` becomes "SKU · name · pack size", the list's own kept as `raw`. */
export async function withLabels<T extends { code: string; name: string; label_code?: string | null }>(rows: T[]): Promise<Array<T & { raw: string; label: ProductLabel }>> {
  const labels = await productLabels();
  return rows.map((r) => {
    // the Product Master product this SKU is (master_sku_no, db/110), else its own code
    const label = labelOf(labels, r.label_code ?? r.code, r.name);
    return { ...r, raw: r.name, name: labelText(label), label };
  });
}
