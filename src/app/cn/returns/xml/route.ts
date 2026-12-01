import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { userFromToken } from "@/lib/access-server";
import { atLeast, levelFor } from "@/lib/access";
import { returnsFile } from "@/lib/cn/sales-return";

export const dynamic = "force-dynamic";

/** The Tally import file for the ticked sales returns (?id=...&id=...). Only builds the file; nothing is sent to Tally. */
export async function GET(req: NextRequest) {
  const me = await userFromToken((await cookies()).get("session")?.value);
  if (!me || !atLeast(levelFor(me, "cn"), "view")) return new NextResponse("Not allowed", { status: 403 });
  const file = await returnsFile(req.nextUrl.searchParams.getAll("id"));
  if (!file) return new NextResponse("No sales return to download - tick at least one that is ready.", { status: 400 });
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  return new NextResponse(file.xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="sales-returns_${day}_${file.count}.xml"`,
    },
  });
}
