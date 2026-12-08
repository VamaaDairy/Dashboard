import { NextResponse, type NextRequest } from "next/server";
import { userFromToken } from "@/lib/access-server";
import { atLeast, levelFor } from "@/lib/access";
import { mastersForDay, validDate } from "@/lib/route-orders/data";
import { mastersXml } from "@/lib/route-orders/tally-masters";

/** The ledgers, groups, stock items and units the day's invoices need, as one Tally import file (for a test company). */
export async function GET(req: NextRequest) {
  const me = await userFromToken(req.cookies.get("session")?.value);
  if (!me || !atLeast(levelFor(me, "routeorders.billing"), "view")) return new NextResponse("Not allowed", { status: 403 });
  const date = validDate(req.nextUrl.searchParams.get("date") ?? undefined);
  const masters = await mastersForDay(date);
  if (!masters) return new NextResponse("No bills for this date", { status: 404 });
  return new NextResponse(mastersXml(masters), {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="Tally_Masters_${date}.xml"`,
      "Cache-Control": "no-store",
    },
  });
}
