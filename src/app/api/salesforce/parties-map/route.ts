import { NextResponse, type NextRequest } from "next/server";
import { fail } from "@/lib/shop/api";
import { sfFromRequest } from "@/lib/salesforce";
import { salesDay } from "@/lib/salesforce/profile";

export const dynamic = "force-dynamic";

/**
 * Gaia Salesforce app, My parties map: every customer assigned to the officer with its saved location and today's state
 * (visited and ordered / visited / ordered without a visit / not visited), the last visit and last order.
 * Distributors only unless ?retailers=1.
 */
export async function GET(req: NextRequest) {
  const login = await sfFromRequest(req);
  if (!login) return fail(401, "Please sign in again.");
  const day = await salesDay(login.staffUid, null, req.nextUrl.searchParams.get("retailers") === "1");
  return NextResponse.json({
    date: day.date,
    punchIn: day.punchIn,
    parties: day.parties.map((p) => ({
      uid: p.uid, name: p.name, code: p.code, retail: p.retail, parent: p.parent, area: p.area, lat: p.lat, lng: p.lng, state: p.state,
      visit: p.visit, orders: p.orders.map((o) => ({ orderId: o.orderId, value: o.value, placedBy: o.placedBy, at: o.at })),
    })),
  });
}
