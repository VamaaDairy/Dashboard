import { NextResponse, type NextRequest } from "next/server";
import { fail } from "@/lib/shop/api";
import { sfFromRequest } from "@/lib/salesforce";
import { monthStart, salesTree, type SalesPerson } from "@/lib/salesforce/targets";

export const dynamic = "force-dynamic";

const shape = (p: SalesPerson) => ({
  uid: p.uid, name: p.name, designation: p.designation, depth: p.depth,
  target: p.target, achieved: p.achieved, team: p.team,
});

/**
 * Gaia Salesforce app, My target: the signed-in officer's target for ?month=YYYY-MM (default this month) and what they
 * achieved (their distributors' orders, split by who placed them; retailer orders apart), and the same for everyone
 * under them, with the team total.
 */
export async function GET(req: NextRequest) {
  const login = await sfFromRequest(req);
  if (!login) return fail(401, "Please sign in again.");
  const month = monthStart(req.nextUrl.searchParams.get("month"));
  const tree = await salesTree(month);
  const i = tree.findIndex((p) => p.uid === login.staffUid);
  if (i < 0) return NextResponse.json({ month, me: null, team: [] });
  const me = tree[i];
  const team: SalesPerson[] = [];
  for (let j = i + 1; j < tree.length && tree[j].depth > me.depth; j++) team.push(tree[j]);
  return NextResponse.json({ month, me: shape(me), team: team.map((p) => ({ ...shape(p), depth: p.depth - me.depth })) });
}
