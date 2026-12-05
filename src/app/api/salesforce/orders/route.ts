import { NextResponse, type NextRequest } from "next/server";
import { fail, readJson, tooMany } from "@/lib/shop/api";
import { listDistOrders, MAX_LINE_QTY, placeDistOrder } from "@/lib/distributor";
import { ownsOpenVisit, sfFromRequest } from "@/lib/salesforce";
import { appOrderExtras } from "@/lib/orders/direct";
import { plant, trackingOf } from "@/lib/dispatch";
import { query } from "@/lib/db";
import { appList } from "@/lib/products/app-products";

export const dynamic = "force-dynamic";

/**
 * The orders of this officer's parties (the ones they booked, and the ones the parties placed themselves), each with its
 * delivery date, until when it can still be changed from the app (editableUntil) and its history - who did what, the
 * officer's own steps as "You".
 */
export async function GET(req: NextRequest) {
  const login = await sfFromRequest(req);
  if (!login) return fail(401, "Please sign in again.");
  const orders = await listDistOrders(login);
  const firms = [...new Set(orders.map((o) => o.firmUid).filter((u): u is string => !!u))];
  const [extras, road, pins, photos] = await Promise.all([
    appOrderExtras(orders.map((o) => o.uid), { kind: "salesman", name: login.name }),
    trackingOf(orders.map((o) => o.uid)),
    // the party's pin, for the delivery map (only a real one in India)
    query<{ uid: string; lat: number; lng: number }>(
      `select uid, latitude::float as lat, longitude::float as lng from fp_firm
        where uid = any($1) and latitude::float between 6 and 37 and longitude::float between 68 and 98`,
      [firms],
    ),
    // each product's photo, so every order line shows it (Distributors list first, then retail, then D2C)
    Promise.all((["distributor", "retail", "d2c"] as const).map((c) => appList(c))),
  ]);
  const pin = new Map(pins.map((p) => [p.uid, { lat: p.lat, lng: p.lng }]));
  const photo = new Map<string, string>();
  for (const list of photos) for (const p of list.products) if (p.image && !photo.has(p.sku)) photo.set(p.sku, p.image);
  return NextResponse.json({
    // the delivery code is the buyer's to give the transporter, not the officer's
    orders: orders.map(({ uid, deliveryCode: _code, ...o }) => ({
      ...o,
      lines: o.lines.map((l) => ({ ...l, image: photo.get(l.sku) ?? null })),
      ...(extras.get(uid) ?? { deliveryDate: null, editableUntil: null, history: [] }),
      // where it is on its road: placed, confirmed, dispatched, out_for_delivery, delivered, not_delivered, cancelled
      step: road.get(uid)?.step ?? "placed",
      // the whole road as the buyer's app sees it: trip, truck, stops before, who received it
      tracking: road.get(uid) ?? { stage: "placed", step: "placed", from: plant(), trip: null },
      partyAt: (o.firmUid && pin.get(o.firmUid)) || null,
    })),
  });
}

/**
 * Book an order on behalf of one of the officer's parties (distributor, super stockist, MFS, institution, PT or
 * retailer), at that party's own prices. Body: { firmUid, visitId?, notes?, lines: [{ sku, qty, packs? }] }.
 * A visit is optional: when one is given it must be the officer's open visit, and the order is linked to it.
 */
export async function POST(req: NextRequest) {
  const login = await sfFromRequest(req);
  if (!login) return fail(401, "Please sign in again.");
  if (tooMany(req, "sf-order", 20)) return fail(429, "Too many orders. Please wait a minute.");
  const b = (await readJson(req, 20_000)) as { firmUid?: unknown; visitId?: unknown; notes?: unknown; lines?: unknown } | null;
  if (!b || !Array.isArray(b.lines) || typeof b.firmUid !== "string") return fail(400, "Invalid order.");
  const visitId = b.visitId == null ? null : Number.isInteger(b.visitId) ? (b.visitId as number) : NaN;
  if (visitId !== null && (Number.isNaN(visitId) || !(await ownsOpenVisit(login.staffUid, visitId)))) {
    return fail(400, "That store visit is no longer open. Check in again, or book the order without a visit.");
  }
  // qty: the pieces in all; packs (optional): how many of them were ordered as whole crates / boxes
  const lines = b.lines.map((l) => {
    const x = l as { sku?: unknown; qty?: unknown; packs?: unknown };
    return { sku: String(x?.sku ?? ""), qty: Number(x?.qty), packs: x?.packs === undefined || x?.packs === null ? null : Number(x.packs) };
  });
  if (lines.some((l) => !l.sku || !Number.isInteger(l.qty) || l.qty < 1 || l.qty > MAX_LINE_QTY)) return fail(400, "Check the quantities.");
  if (lines.some((l) => l.packs !== null && (!Number.isInteger(l.packs) || l.packs < 0 || l.packs > l.qty))) return fail(400, "Check the quantities.");
  const r = await placeDistOrder(login, {
    firmUid: b.firmUid, visitId, notes: typeof b.notes === "string" ? b.notes : null, lines,
  });
  return r.ok ? NextResponse.json({ orderId: r.orderId, total: r.total }, { status: 201 }) : fail(400, r.error);
}
