import { NextResponse, type NextRequest } from "next/server";
import { fail, tooMany } from "@/lib/shop/api";
import { customerFromRequest } from "@/lib/shop/customer";
import { checkTopup } from "@/lib/payments/easebuzz";
import { walletJson } from "@/lib/shop/wallet";

export const dynamic = "force-dynamic";

/** How a payment into the wallet went, asked of Easebuzz. Returns { added, amount, wallet }. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ txnid: string }> }) {
  if (tooMany(req, "wallet-check", 30)) return fail(429, "Too many requests. Please wait a minute.");
  const me = await customerFromRequest(req);
  if (!me) return fail(401, "Please sign in again.");
  const t = await checkTopup(me, (await ctx.params).txnid);
  if (!t) return fail(404, "Payment not found.");
  return NextResponse.json({ added: t.status === "success", amount: t.amount, wallet: await walletJson(me.id) });
}
