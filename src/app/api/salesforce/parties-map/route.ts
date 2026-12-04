import { NextResponse, type NextRequest } from "next/server";
import { fail } from "@/lib/shop/api";
import { sfFromRequest } from "@/lib/salesforce";
import { plannedRoute, salesDay } from "@/lib/salesforce/profile";
import { achievement, monthStart } from "@/lib/salesforce/targets";
import { inTeam } from "@/lib/employee/team";
import { one } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Gaia Salesforce app, the parties map: every customer assigned to the officer - distributors and retailers, each marked
 * which it is - with its saved location and today's state (visited and ordered / visited / ordered without a visit / not
 * visited), the last visit and last order. Distributors only unless ?retailers=1.
 *
 * With it, the officer's day on the same map: punch in / out, the route the phone recorded (and km), each outlet visit in
 * order, the planned route through that day's beats, and this month's target against what is achieved so far.
 *
 * ?staff=<uid>: a manager sees the parties of someone under them in the reporting line (never anyone else's).
 * ?date=YYYY-MM-DD: an earlier day (default today); never a day ahead.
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
  const today = (await one<{ d: string }>(`select (now() at time zone 'Asia/Kolkata')::date::text as d`))!.d;
  const askedDate = req.nextUrl.searchParams.get("date");
  const date = askedDate && /^\d{4}-\d{2}-\d{2}$/.test(askedDate) && askedDate <= today ? askedDate : today;
  const month = monthStart(date.slice(0, 7));
  const [day, who, planned, achieved, target] = await Promise.all([
    salesDay(staff, date, req.nextUrl.searchParams.get("retailers") === "1"),
    one<{ name: string }>(`select trim(concat_ws(' ', first_name, last_name)) as name from fp_staff where uid = $1`, [staff]),
    plannedRoute(staff, date),
    achievement(staff, month),
    one<{ value: number }>(`select value::float as value from sf_target where staff_uid = $1 and month = $2::date`, [staff, month]),
  ]);
  // the phone records a point every few seconds: at most ~400 for the map, evenly spread, the last one kept
  const step = Math.max(1, Math.ceil(day.points.length / 400));
  const route = day.points.filter((_, i) => i % step === 0 || i === day.points.length - 1).map((p) => ({ lat: p.lat, lng: p.lng, at: new Date(p.at).toISOString() }));
  const num = (v: unknown) => (v === null || v === undefined || v === "" || Number(v) === 0 ? null : Number(v));
  return NextResponse.json({
    date: day.date,
    staff: { uid: staff, name: who?.name ?? null, self: staff === login.staffUid },
    punchIn: day.punchIn,
    punchOut: day.punchOut,
    km: day.km,
    route,
    visits: day.visits.map((v) => ({
      id: v.id, name: v.store, lat: num(v.lat), lng: num(v.lng), inAt: new Date(v.inAt).toISOString(), outAt: v.outAt ? new Date(v.outAt).toISOString() : null,
      verified: v.verified, outcome: v.outcome, orders: v.orders, value: v.value,
    })),
    planned: { beats: planned.beats, stops: planned.stops, unplaced: planned.unplaced },
    // the month's target: distributor orders count toward it; retailer orders are shown apart
    target: { month, value: target?.value ?? null, achieved: achieved.value, orders: achieved.orders, retailValue: achieved.retailValue },
    parties: day.parties.map((p) => ({
      uid: p.uid, name: p.name, code: p.code, retail: p.retail, kind: p.kind, parent: p.parent, area: p.area, lat: p.lat, lng: p.lng, state: p.state,
      visit: p.visit, orders: p.orders.map((o) => ({ orderId: o.orderId, value: o.value, placedBy: o.placedBy, at: o.at })),
    })),
  });
}
