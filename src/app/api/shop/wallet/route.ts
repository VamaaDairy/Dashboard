import { NextResponse, type NextRequest } from "next/server";
import { fail } from "@/lib/shop/api";
import { customerFromRequest } from "@/lib/shop/customer";
import { walletJson } from "@/lib/shop/wallet";

export const dynamic = "force-dynamic";

/** The signed-in customer's Gaia wallet: the balance and the latest entries, newest first. */
export async function GET(req: NextRequest) {
  const me = await customerFromRequest(req);
  if (!me) return fail(401, "Please sign in again.");
  return NextResponse.json(await walletJson(me.id));
}
