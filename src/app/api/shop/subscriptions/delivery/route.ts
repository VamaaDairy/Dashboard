import { NextResponse, type NextRequest } from "next/server";
import { fail, readJson } from "@/lib/shop/api";
import { customerFromRequest } from "@/lib/shop/customer";
import { addressOf } from "@/lib/shop/addresses";
import { deliveryArea } from "@/lib/shop/area";
import { setSubscriptionDelivery } from "@/lib/shop/subscriptions";

export const dynamic = "force-dynamic";

/** Where the subscription deliveries go and the instructions for the rider. Body: { addressId?, notes? }. */
export async function PUT(req: NextRequest) {
  const me = await customerFromRequest(req);
  if (!me) return fail(401, "Please sign in again.");
  const b = (await readJson(req, 2000)) as { addressId?: unknown; notes?: unknown } | null;
  const notes = typeof b?.notes === "string" ? b.notes.trim().slice(0, 200) : undefined;
  if (b?.addressId === undefined && notes === undefined) return fail(400, "Nothing to change.");
  let to;
  if (b?.addressId !== undefined) {
    const a = await addressOf(me.id, Number(b.addressId) || 0);
    if (!a) return fail(404, "That address no longer exists.");
    const area = await deliveryArea(a);
    if (!area.ok) return fail(409, area.message);
    to = { address: a.address, pincode: a.pincode, lat: a.lat, lng: a.lng };
  }
  await setSubscriptionDelivery(me.id, { to, notes });
  return NextResponse.json({ ok: true });
}
