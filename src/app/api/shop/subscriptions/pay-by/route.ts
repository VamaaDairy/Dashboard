import { NextResponse, type NextRequest } from "next/server";
import { fail, readJson, tooMany } from "@/lib/shop/api";
import { customerFromRequest } from "@/lib/shop/customer";
import { query } from "@/lib/db";
import { activeMandate, startMandate } from "@/lib/shop/autopay";
import { packState, raisePack } from "@/lib/shop/packs";
import { payByOf, subscriptionPayView } from "@/lib/shop/wallet-subs";

export const dynamic = "force-dynamic";

/**
 * How the customer's subscriptions are paid. Body: { payBy: "wallet" | "autopay" }.
 *   wallet   each delivery's amount comes from the Gaia wallet. Only once no autopay deliveries are left (they were paid
 *            for, so they are used first); a pack still waiting to go to the bank is dropped.
 *   autopay  UPI Autopay packs again: with autopay already set up the next pack is raised; otherwise { url } is the
 *            page that opens the UPI app to approve autopay and pay the first period.
 * Returns the pay view (as in GET /wallet's [subscription]), plus url when the UPI app has to be opened.
 */
export async function POST(req: NextRequest) {
  if (tooMany(req, "pay-by", 10)) return fail(429, "Too many requests. Please wait a minute.");
  const c = await customerFromRequest(req);
  if (!c) return fail(401, "Please sign in again.");
  const b = (await readJson(req, 500)) as { payBy?: unknown } | null;
  const to = b?.payBy;
  if (to !== "wallet" && to !== "autopay") return fail(400, "Choose wallet or autopay.");
  const now = await payByOf(c.id);
  if (to === now) return NextResponse.json(await subscriptionPayView(c.id));

  if (to === "wallet") {
    const st = await packState(c.id);
    if (st.daysLeft > 0) return fail(409, "Your autopay deliveries are still running. You can pay from the wallet once they are used.");
    if (st.open && st.open.status !== "pending") return fail(409, "An autopay payment is already with your bank. Try again once it is done.");
    await query(`update shop_customer set sub_pay = 'wallet' where id = $1`, [c.id]);
    await query(`update shop_charge set status = 'cancelled', failure = 'Paying from the wallet', updated_at = now() where customer_id = $1 and kind = 'pack' and status = 'pending'`, [c.id]);
    return NextResponse.json(await subscriptionPayView(c.id));
  }

  await query(`update shop_customer set sub_pay = 'autopay' where id = $1`, [c.id]);
  if (await activeMandate(c.id)) {
    await raisePack(c.id);
    return NextResponse.json(await subscriptionPayView(c.id));
  }
  const m = await startMandate(c);
  if (!m.ok) {
    await query(`update shop_customer set sub_pay = 'wallet' where id = $1`, [c.id]);
    return fail(m.status, m.error);
  }
  return NextResponse.json({ ...(await subscriptionPayView(c.id)), url: m.url });
}
