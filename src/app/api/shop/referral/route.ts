import { NextResponse, type NextRequest } from "next/server";
import { fail, tooMany } from "@/lib/shop/api";
import { customerFromRequest } from "@/lib/shop/customer";
import { cleanCode, referralOffer, referralView, referrerBy } from "@/lib/shop/referral";

export const dynamic = "force-dynamic";

/**
 * ?code=GAIAXXXXX (no sign-in, while creating an account): whose code it is - { ok, name, friendAmount }.
 * Without a code: the signed-in customer's Refer & Earn - their code, the amounts (null while it is off), friends, earned.
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("code");
  if (q !== null) {
    if (tooMany(req, "referral-code", 15)) return fail(429, "Too many attempts. Please wait a minute.");
    const r = await referrerBy(cleanCode(q));
    if (!r) return fail(404, "That referral code is not valid.");
    return NextResponse.json({ ok: true, name: r.name, friendAmount: (await referralOffer())?.friendAmount ?? 0 });
  }
  const me = await customerFromRequest(req);
  if (!me) return fail(401, "Please sign in again.");
  return NextResponse.json(await referralView(me.id));
}
