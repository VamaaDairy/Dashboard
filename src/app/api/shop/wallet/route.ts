import { NextResponse, type NextRequest } from "next/server";
import { fail } from "@/lib/shop/api";
import { customerFromRequest } from "@/lib/shop/customer";
import { checkTopup, easebuzzReady, TOPUP_MAX, TOPUP_MIN } from "@/lib/payments/easebuzz";
import { walletJson } from "@/lib/shop/wallet";
import { subscriptionPayView } from "@/lib/shop/wallet-subs";

export const dynamic = "force-dynamic";

/**
 * The signed-in customer's Gaia wallet: the balance and the latest entries, newest first, and how much can be added at
 * once (topup null: adding money is not available), and [subscription]: how the subscriptions are paid (wallet or
 * autopay), till when that lasts and when to recharge. ?check=1 (the wallet screen) first asks Easebuzz about money added
 * lately that has not been confirmed, e.g. the app was closed before the payment came back.
 */
export async function GET(req: NextRequest) {
  const me = await customerFromRequest(req);
  if (!me) return fail(401, "Please sign in again.");
  if (req.nextUrl.searchParams.get("check") === "1") await checkTopup(me);
  return NextResponse.json({ ...(await walletJson(me.id)), topup: easebuzzReady() ? { min: TOPUP_MIN, max: TOPUP_MAX } : null, subscription: await subscriptionPayView(me.id) });
}
