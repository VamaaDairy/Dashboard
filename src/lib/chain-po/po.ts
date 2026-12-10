import "server-only";
import { one, query } from "@/lib/db";
import { placeDistOrder } from "@/lib/distributor";
import { editOrder } from "@/lib/orders/direct";
import { DMART_NOTE, RELIANCE_NOTE } from "@/lib/instamart/note";
import type { ChainPo } from "./pdf";

/**
 * DMart and Reliance purchase orders -> orders, the way Instamart's are (src/lib/instamart/po.ts): every PO becomes
 * one order for that store's customer, booked by the store's sales officer (its sales contact, from their Salesforce
 * login) so the Dashboard shows it as theirs, marked AI; priced at the customer's own price list, for the PO's delivery
 * date. A store can get several POs a day (each its own order); one that already has an order for that day booked any
 * other way (its app, or by hand) is left alone, so nothing is ordered twice. Reliance's change order puts the revised
 * quantities on the PO's order while it is still pending and not sent to Logistics.
 */

export type ChainPoResult = { chain: string; poNumber: string; store: string; status: "placed" | "changed" | "skipped" | "failed" | "seen"; orderId?: number; note?: string };

export const noteOf = (po: Pick<ChainPo, "chain" | "poNumber">) => `${po.chain === "dmart" ? DMART_NOTE : RELIANCE_NOTE} ${po.poNumber}`;
const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

export async function placeChainPo(po: ChainPo, messageId: string | null, opts: { dryRun?: boolean } = {}): Promise<ChainPoResult> {
  const base = { chain: po.chain, poNumber: po.poNumber, store: po.storeName || po.store };
  if (await one(`select 1 from chain_po where chain = $1 and po_number = $2 and revision = $3`, [po.chain, po.poNumber, po.revision])) return { ...base, status: "seen" };
  const record = async (r: ChainPoResult, firmUid: string | null) => {
    if (opts.dryRun) return r;
    await query(
      `insert into chain_po (chain, po_number, revision, message_id, store, store_name, firm_uid, po_date, delivery_date, lines, status, order_id, note)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) on conflict do nothing`,
      [po.chain, po.poNumber, po.revision, messageId, po.store, po.storeName, firmUid, po.poDate, po.deliveryDate, JSON.stringify(po.lines),
        r.status === "seen" ? "skipped" : r.status, r.orderId ?? null, r.note ?? null],
    );
    console.log(`[chain-po] ${po.chain} PO ${po.poNumber}${po.revision ? ` rev ${po.revision}` : ""} (${base.store}): ${r.status}${r.orderId ? ` order #${r.orderId}` : ""}${r.note ? ` - ${r.note}` : ""}`);
    return r;
  };
  if (po.draft) return record({ ...base, status: "skipped", note: "A draft PO: only the final PO is ordered." }, null);

  const firm = await one<{ uid: string; name: string }>(
    `select f.uid, f.name from chain_po_store s join fp_firm f on f.uid = s.firm_uid where s.chain = $1 and s.store = $2`, [po.chain, po.store]);
  const label = po.chain === "dmart" ? `DMart store ${po.store || "?"}` : `Reliance site ${po.store || "?"}`;
  if (!firm) return record({ ...base, status: "failed", note: `${label} (${po.storeName || "no name"}) is not linked to a customer.` }, null);
  if (!po.deliveryDate) return record({ ...base, status: "failed", note: "The PO has no delivery date." }, firm.uid);

  const eans = await query<{ ean: string; sku: string }>(`select ean, sku from chain_po_item where ean = any($1)`, [po.lines.map((l) => l.ean)]);
  const skuOf = new Map(eans.map((e) => [e.ean, e.sku]));
  const missing = po.lines.filter((l) => !skuOf.has(l.ean));
  if (missing.length) return record({ ...base, status: "failed", note: `Article ${missing.map((l) => `${l.ean} (${l.desc})`).join(", ")} is not linked to our product.` }, firm.uid);
  const qty = new Map<string, number>();
  for (const l of po.lines) if (l.qty > 0) qty.set(skuOf.get(l.ean)!, (qty.get(skuOf.get(l.ean)!) ?? 0) + Math.round(l.qty));
  if (!qty.size) return record({ ...base, status: "failed", note: "The PO has no quantity." }, firm.uid);

  // a change order: the revised quantities on the PO's own order
  if (po.revision > 0) {
    const was = await one<{ uid: string; order_id: number }>(
      `select b.uid, b.order_id from fp_booking_order b where b.from_firm_uid = $1 and b.app_notes = $2 and lower(b.status) not in ('cancelled', 'rejected') order by b.order_id desc limit 1`,
      [firm.uid, noteOf(po)]);
    if (!was) return record({ ...base, status: "failed", note: `Change order ${po.revision}: no order of PO ${po.poNumber} to change. Place it by hand if it is wanted.` }, firm.uid);
    if (opts.dryRun) return { ...base, status: "changed", orderId: was.order_id, note: `would change order #${was.order_id} to ${[...qty].map(([s, q]) => `${s} x ${q}`).join(", ")}` };
    const r = await editOrder(was.uid, qty, { name: "AI (Reliance change order)", kind: "office" }, `Reliance change order ${po.revision} of PO ${po.poNumber}`);
    if (!r.ok) return record({ ...base, status: "failed", orderId: was.order_id, note: `Change order ${po.revision}: ${r.error} Change it by hand.` }, firm.uid);
    return record({ ...base, status: "changed", orderId: was.order_id, note: `Order #${was.order_id} changed to the revised quantities.` }, firm.uid);
  }

  // an old PO (read late, or on the first run): its day has gone
  if (po.deliveryDate < todayIst()) return record({ ...base, status: "skipped", note: `Its delivery date ${po.deliveryDate} has passed.` }, firm.uid);

  // already ordered for that day some other way (its app, or by hand): leave it
  const had = await one<{ order_id: number }>(
    `select order_id from fp_booking_order where from_firm_uid = $1 and delivery_date = $2::date and lower(status) not in ('cancelled', 'rejected')
       and coalesce(app_notes, '') !~ '^(DMart|Reliance|Instamart) PO ' order by order_id limit 1`,
    [firm.uid, po.deliveryDate]);
  if (had) return record({ ...base, status: "skipped", orderId: had.order_id, note: `${firm.name} already has order #${had.order_id} for ${po.deliveryDate}.` }, firm.uid);

  // booked by the store's sales officer (its sales contact in Customer Masters), as from the Salesforce app
  const officer = await one<{ id: number; uid: string; name: string; phone: string }>(
    `select l.id, s.uid, trim(s.first_name || ' ' || coalesce(s.last_name, '')) as name, l.phone
     from fp_firm f join fp_staff s on s.uid = f.sales_contact_uid
     join dist_login l on l.staff_uid = s.uid and l.kind = 'salesman' and l.active
     where f.uid = $1 order by l.id limit 1`, [firm.uid]);
  if (!officer) return record({ ...base, status: "failed", note: `${firm.name} has no sales officer with a Salesforce login to book it.` }, firm.uid);
  const lines = [...qty].map(([sku, q]) => ({ sku, qty: q }));
  if (opts.dryRun) return { ...base, status: "placed", note: `${officer.name} would order ${lines.map((l) => `${l.sku} x ${l.qty}`).join(", ")} for ${firm.name} on ${po.deliveryDate}` };
  const login = { id: officer.id, kind: "salesman" as const, firmUid: null, staffUid: officer.uid, name: officer.name, phone: officer.phone };
  const placed = await placeDistOrder(login, { firmUid: firm.uid, lines, notes: noteOf(po), deliveryDate: po.deliveryDate });
  if (!placed.ok) return record({ ...base, status: "failed", note: placed.error }, firm.uid);
  return record({ ...base, status: "placed", orderId: placed.orderId, note: `₹${placed.total.toLocaleString("en-IN")}` }, firm.uid);
}
