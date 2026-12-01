import { NextResponse, type NextRequest } from "next/server";
import { fail } from "@/lib/shop/api";
import { empFromRequest } from "@/lib/employee";
import { teamOf } from "@/lib/employee/team";
import { monthStart, salesTree } from "@/lib/salesforce/targets";

export const dynamic = "force-dynamic";

/**
 * Gaia Salesforce app, My team: everyone under the signed-in employee in the reporting line, every level down, with
 * today's attendance, sales day, last position, visits and orders, and orders / revenue / visits over ?days= (default 7).
 */
export async function GET(req: NextRequest) {
  const me = await empFromRequest(req);
  if (!me) return fail(401, "Please sign in again.");
  const [members, tree] = await Promise.all([teamOf(me.staffUid, Number(req.nextUrl.searchParams.get("days") ?? 7)), salesTree(monthStart(null))]);
  // each member's target this month and what they achieved (their distributors' orders); a manager's team total too
  const byUid = new Map(tree.map((p) => [p.uid, p]));
  return NextResponse.json({
    members: members.map((m) => {
      const p = byUid.get(m.uid);
      return { ...m, target: p ? { target: p.target, achieved: p.achieved.value, retail: p.achieved.retailValue, team: p.team } : null };
    }),
  });
}
