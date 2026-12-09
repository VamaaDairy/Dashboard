import "server-only";
import ExcelJS from "exceljs";
import { one, query } from "@/lib/db";
import { placeDistOrder } from "@/lib/distributor";
import { INSTAMART_NOTE } from "./note";

/**
 * Instamart (Swinsta Ent Pvt Ltd) purchase orders -> orders. Each PO mail carries an Excel ("DSD PO"): a few rows of
 * vendor and buyer details, two header rows, then one row per item line, with the store (POD ID / POD Name), the PO
 * number, its dates, the item code and the quantity in pieces. One Excel can hold several stores' POs.
 *
 * Every PO becomes one order for that store, placed like the store's own app order (placeDistOrder): priced at the
 * customer's own price list, for the PO's expected delivery date. A PO is read once (instamart_po); a store that
 * already has an order for that delivery day is skipped, so nothing is ordered twice.
 */

export interface PoLine { code: string; desc: string; qty: number; rate: number }
export interface Po {
  poNumber: string;
  podId: string;
  podName: string;
  poDate: string | null;
  deliveryDate: string | null;
  lines: PoLine[];
}

const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };

/** "Dec 6, 2026" (or a real date cell) -> "2026-12-06". */
export function poDate(v: unknown): string | null {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const m = /^\s*([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+(\d{4})/.exec(String(v ?? ""));
  const mm = m && MONTHS[m[1].toLowerCase()];
  return m && mm ? `${m[3]}-${mm}-${m[2].padStart(2, "0")}` : null;
}

const cellText = (v: ExcelJS.CellValue): string => {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    const o = v as { result?: unknown; text?: unknown; richText?: Array<{ text: string }> };
    if (o.richText) return o.richText.map((r) => r.text).join("");
    return String(o.result ?? o.text ?? "");
  }
  return String(v);
};
const num = (s: string) => Number(s.replace(/,/g, "")) || 0;

/** The POs in one Instamart PO Excel, by PO number. */
export async function readPoExcel(data: Buffer | ArrayBuffer): Promise<Po[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as ArrayBuffer);
  const pos = new Map<string, Po>();
  for (const ws of wb.worksheets) {
    let col: Record<string, number> | null = null;
    ws.eachRow((row) => {
      const cells = (row.values as ExcelJS.CellValue[]).slice(1).map(cellText).map((s) => s.trim());
      if (cells[0] === "POD ID") {
        // the header (twice); the first column of each name
        col = {};
        cells.forEach((h, i) => { if (col && !(h in col)) col[h] = i; });
        return;
      }
      if (!col || !/^\d+$/.test(cells[0] ?? "")) return;
      const c = col as Record<string, number>;
      const get = (h: string) => (c[h] === undefined ? "" : (cells[c[h]] ?? ""));
      const poNumber = get("PO Number");
      const code = get("Item Code");
      if (!poNumber || !code) return;
      let po = pos.get(poNumber);
      if (!po) {
        po = { poNumber, podId: get("POD ID"), podName: get("POD Name"), poDate: poDate(get("PO Date")), deliveryDate: poDate(get("Expected Delivery Date")), lines: [] };
        pos.set(poNumber, po);
      }
      po.lines.push({ code, desc: get("Item Desc"), qty: num(get("Qty")), rate: num(get("Unit Base Cost (INR)")) });
    });
  }
  return [...pos.values()];
}

export type PoResult = { poNumber: string; store: string; status: "placed" | "skipped" | "failed" | "seen"; orderId?: number; note?: string };

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The customer an Instamart store orders as: saved by POD ID, else the one active customer of the same name. */
async function storeFirm(po: Po): Promise<{ uid: string; name: string } | null> {
  const saved = await one<{ uid: string; name: string }>(
    `select f.uid, f.name from instamart_store s join fp_firm f on f.uid = s.firm_uid where s.pod_id = $1`, [po.podId]);
  if (saved) return saved;
  const named = await query<{ uid: string; name: string }>(
    `select uid, name from fp_firm where active = 1 and regexp_replace(lower(name), '[^a-z0-9]', '', 'g') = $1`, [key(po.podName)]);
  if (named.length !== 1) return null;
  await query(`insert into instamart_store (pod_id, pod_name, firm_uid) values ($1, $2, $3) on conflict (pod_id) do nothing`,
    [po.podId, po.podName, named[0].uid]);
  return named[0];
}

/**
 * Places one PO as an order (once). dryRun: works it all out (store, products, prices, an existing order) and writes
 * nothing - used to check a PO against the live data.
 */
export async function placePo(po: Po, messageId: string | null, opts: { dryRun?: boolean } = {}): Promise<PoResult> {
  const base = { poNumber: po.poNumber, store: po.podName };
  if (await one(`select 1 from instamart_po where po_number = $1`, [po.poNumber])) return { ...base, status: "seen" };
  const record = async (r: PoResult, firmUid: string | null) => {
    if (opts.dryRun) return r;
    await query(
      `insert into instamart_po (po_number, message_id, pod_id, pod_name, firm_uid, po_date, delivery_date, lines, status, order_id, note)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) on conflict (po_number) do nothing`,
      [po.poNumber, messageId, po.podId, po.podName, firmUid, po.poDate, po.deliveryDate, JSON.stringify(po.lines), r.status, r.orderId ?? null, r.note ?? null],
    );
    console.log(`[instamart] PO ${po.poNumber} (${po.podName}): ${r.status}${r.orderId ? ` order #${r.orderId}` : ""}${r.note ? ` - ${r.note}` : ""}`);
    return r;
  };

  const firm = await storeFirm(po);
  if (!firm) return record({ ...base, status: "failed", note: `No customer named "${po.podName}" (Instamart store ${po.podId}).` }, null);
  if (!po.deliveryDate) return record({ ...base, status: "failed", note: "The PO has no expected delivery date." }, firm.uid);
  // an old PO (read late, or on the first run): its day has gone, so nothing is ordered for it
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  if (po.deliveryDate < today) return record({ ...base, status: "skipped", note: `Its delivery date ${po.deliveryDate} has passed.` }, firm.uid);

  const codes = await query<{ code: string; sku: string }>(`select code, sku from instamart_item where code = any($1)`, [po.lines.map((l) => l.code)]);
  const skuOf = new Map(codes.map((c) => [c.code, c.sku]));
  const missing = po.lines.filter((l) => !skuOf.has(l.code));
  if (missing.length) {
    return record({ ...base, status: "failed", note: `Instamart item ${missing.map((l) => `${l.code} (${l.desc})`).join(", ")} is not linked to our product.` }, firm.uid);
  }
  const lines = po.lines.filter((l) => l.qty > 0).map((l) => ({ sku: skuOf.get(l.code)!, qty: l.qty }));
  if (!lines.length) return record({ ...base, status: "failed", note: "The PO has no quantity." }, firm.uid);

  // already ordered for that day (by the store's app, or by hand): leave it
  const had = await one<{ order_id: number }>(
    `select order_id from fp_booking_order where from_firm_uid = $1 and delivery_date = $2::date and lower(status) not in ('cancelled', 'rejected') order by order_id limit 1`,
    [firm.uid, po.deliveryDate]);
  if (had) return record({ ...base, status: "skipped", orderId: had.order_id, note: `${firm.name} already has order #${had.order_id} for ${po.deliveryDate}.` }, firm.uid);

  // booked by the store's sales officer (its sales contact in Customer Masters - Nehal for Instamart), as from the
  // Salesforce app; the Dashboard shows it as theirs, marked AI (the notes start "Instamart PO")
  const officer = await one<{ id: number; uid: string; name: string; phone: string }>(
    `select l.id, s.uid, trim(s.first_name || ' ' || coalesce(s.last_name, '')) as name, l.phone
     from fp_firm f join fp_staff s on s.uid = f.sales_contact_uid
     join dist_login l on l.staff_uid = s.uid and l.kind = 'salesman' and l.active
     where f.uid = $1 order by l.id limit 1`, [firm.uid]);
  if (!officer) return record({ ...base, status: "failed", note: `${firm.name} has no sales officer with a Salesforce login to book it.` }, firm.uid);
  if (opts.dryRun) return { ...base, status: "placed", note: `${officer.name} would order ${lines.map((l) => `${l.sku} x ${l.qty}`).join(", ")} for ${po.deliveryDate}` };
  const login = { id: officer.id, kind: "salesman" as const, firmUid: null, staffUid: officer.uid, name: officer.name, phone: officer.phone };
  const placed = await placeDistOrder(login, { firmUid: firm.uid, lines, notes: `${INSTAMART_NOTE} ${po.poNumber}`, deliveryDate: po.deliveryDate });
  if (!placed.ok) return record({ ...base, status: "failed", note: placed.error }, firm.uid);
  return record({ ...base, status: "placed", orderId: placed.orderId, note: `₹${placed.total.toLocaleString("en-IN")}` }, firm.uid);
}
