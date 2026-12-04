import { NextResponse, type NextRequest } from "next/server";
import { fail, readJson, tooMany } from "@/lib/shop/api";
import { sfFromRequest } from "@/lib/salesforce";
import { cancelOrderFromApp } from "@/lib/orders/direct";

export const dynamic = "force-dynamic";

/**
 * The sales officer cancels a pending order of one of their parties before the cutoff (one they booked or one the party
 * placed). The party is told; the cancel goes in the order's history under the officer's name. Body (optional): { reason }
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ orderId: string }> }) {
  const login = await sfFromRequest(req);
  if (!login) return fail(401, "Please sign in again.");
  if (tooMany(req, "sf-order-cancel", 20)) return fail(429, "Please wait a minute.");
  const id = Number((await params).orderId);
  if (!Number.isInteger(id) || id < 1) return fail(404, "Order not found.");
  const b = (await readJson(req, 2_000)) as { reason?: unknown } | null;
  const r = await cancelOrderFromApp(login, id, typeof b?.reason === "string" ? b.reason.slice(0, 300) : undefined);
  return r.ok ? NextResponse.json({ ok: true }) : fail(400, r.error);
}
