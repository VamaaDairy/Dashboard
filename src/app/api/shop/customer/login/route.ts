import { NextResponse, type NextRequest } from "next/server";
import { fail, readJson, tooMany } from "@/lib/shop/api";
import { customerJson, customerLogin, parseSignup, type SignupDetails } from "@/lib/shop/customer";
import { outsideArea } from "@/lib/shop/addresses";
import { cleanCode, referrerBy } from "@/lib/shop/referral";

export const dynamic = "force-dynamic";

/**
 * Customer signs in with mobile number + 5-digit PIN; the app keeps the returned token.
 * Body: { phone, pin, name?, mode?, otp? } - mode "signup" creates the account (with `name` and the `otp`
 * texted to the number by /customer/otp, and from app 1.4.0 `details`: { firstName, lastName, dob?, anniversary?,
 * address: { houseNo, street, landmark?, pincode, lat, lng }, referralCode? }), "signin" needs an existing one.
 */
export async function POST(req: NextRequest) {
  if (tooMany(req, "customer-login", 10)) return fail(429, "Too many attempts. Please wait a minute.");
  const b = (await readJson(req, 5000)) as { phone?: unknown; pin?: unknown; name?: unknown; mode?: unknown; otp?: unknown; details?: unknown } | null;
  const phone = String(b?.phone ?? "").replace(/\D/g, "").slice(-10);
  const pin = String(b?.pin ?? "");
  let name = String(b?.name ?? "").trim();
  if (!/^[6-9]\d{9}$/.test(phone)) return fail(400, "Enter a valid 10-digit mobile number.");
  if (!/^\d{5}$/.test(pin)) return fail(400, "The PIN is 5 digits.");

  const mode = b?.mode === "signin" || b?.mode === "signup" ? b.mode : undefined;
  if (mode === "signup" && b?.details === undefined && name.length < 2) return fail(400, "Enter your name to create your account.", { name: "Enter your name" });

  // everything on the form is checked before the SMS code is used up
  let details: SignupDetails | null = null;
  if (mode === "signup" && b?.details !== undefined) {
    const d = parseSignup(b.details);
    if (!d.ok) return fail(400, d.error);
    const outside = await outsideArea(d.details.address);
    if (outside) return fail(409, outside);
    const code = cleanCode((b.details as { referralCode?: unknown }).referralCode);
    if (code && !(await referrerBy(code))) return fail(409, "That referral code is not valid. Check it, or leave it empty.");
    details = { ...d.details, referralCode: code || null };
    name = `${details.firstName} ${details.lastName}`;
  }

  const r = await customerLogin(phone, pin, name, mode, String(b?.otp ?? ""), details);
  if (!r.ok) return fail(r.status, r.error);
  return NextResponse.json({ token: r.token, created: r.created, customer: customerJson(r.customer) });
}
