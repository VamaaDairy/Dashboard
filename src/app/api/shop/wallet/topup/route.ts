import { NextResponse, type NextRequest } from "next/server";
import { fail, readJson, tooMany } from "@/lib/shop/api";
import { customerFromRequest } from "@/lib/shop/customer";
import { startTopup } from "@/lib/payments/easebuzz";

export const dynamic = "force-dynamic";

/** Add money to the wallet. Body: { amount } in whole rupees. Returns { txnid, accessKey, mode } to open Easebuzz with. */
export async function POST(req: NextRequest) {
  if (tooMany(req, "wallet-topup", 10)) return fail(429, "Too many attempts. Please wait a minute.");
  const me = await customerFromRequest(req);
  if (!me) return fail(401, "Please sign in again.");
  const b = (await readJson(req, 1000)) as { amount?: unknown } | null;
  const r = await startTopup(me, Number(b?.amount));
  if (!r.ok) return fail(r.status, r.error);
  return NextResponse.json({ txnid: r.txnid, accessKey: r.accessKey, mode: r.mode }, { status: 201 });
}
