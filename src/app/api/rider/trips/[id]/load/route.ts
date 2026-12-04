import { NextResponse, type NextRequest } from "next/server";
import { fail, readJson, tooMany } from "@/lib/shop/api";
import { riderFromRequest } from "@/lib/shop/rider";
import { acceptLoad } from "@/lib/dispatch";
import { loadsOf } from "@/lib/dispatch/load";

export const dynamic = "force-dynamic";

/**
 * The transporter accepts the load at the plant: everything the trip shows is on the vehicle (the handover; the trip
 * cannot start before). What is kept is the load as the server counts it now, product by product.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (tooMany(req, "trip", 30)) return fail(429, "Too many requests.");
  const rider = await riderFromRequest(req);
  if (!rider) return fail(401, "Please sign in again.");
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id < 1) return fail(404, "Trip not found.");
  await readJson(req, 500);
  const load = (await loadsOf([id])).get(id) ?? [];
  const r = await acceptLoad(rider.id, id, load.map((l) => ({ sku: l.sku, name: l.name, qty: l.qty, unit: l.pack?.unit ?? null, packs: l.packs, loose: l.loose, base: l.pack?.base ?? "PCS" })));
  return r.ok ? NextResponse.json({ ok: true }) : fail(409, r.error);
}
