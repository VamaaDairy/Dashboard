import { NextResponse, type NextRequest } from "next/server";
import { fail } from "@/lib/shop/api";
import { sfFromRequest } from "@/lib/salesforce";
import { salesDay } from "@/lib/salesforce/profile";
import { inTeam } from "@/lib/employee/team";
import { one } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Gaia Salesforce app, the parties map: every customer assigned to the officer - distributors and retailers, each marked
 * which it is - with its saved location and today's state (visited and ordered / visited / ordered without a visit / not
 * visited), the last visit and last order. Distributors only unless ?retailers=1.
 *
 * ?staff=<uid>: a manager sees the parties of someone under them in the reporting line (never anyone else's).
 */
export async function GET(req: NextRequest) {
  const login = await sfFromRequest(req);
  if (!login) return fail(401, "Please sign in again.");
  const asked = req.nextUrl.searchParams.get("staff");
  let staff = login.staffUid;
  if (asked && asked !== login.staffUid) {
    if (!/^[0-9a-f-]{36}$/i.test(asked) || !(await inTeam(login.staffUid, asked))) return fail(403, "You can only see the parties of people in your team.");
    staff = asked;
  }
  const [day, who] = await Promise.all([
    salesDay(staff, null, req.nextUrl.searchParams.get("retailers") === "1"),
    one<{ name: string }>(`select trim(concat_ws(' ', first_name, last_name)) as name from fp_staff where uid = $1`, [staff]),
  ]);
  return NextResponse.json({
    date: day.date,
    staff: { uid: staff, name: who?.name ?? null, self: staff === login.staffUid },
    punchIn: day.punchIn,
    parties: day.parties.map((p) => ({
      uid: p.uid, name: p.name, code: p.code, retail: p.retail, kind: p.kind, parent: p.parent, area: p.area, lat: p.lat, lng: p.lng, state: p.state,
      visit: p.visit, orders: p.orders.map((o) => ({ orderId: o.orderId, value: o.value, placedBy: o.placedBy, at: o.at })),
    })),
  });
}
