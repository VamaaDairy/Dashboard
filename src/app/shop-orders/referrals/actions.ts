"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { userFromToken } from "@/lib/access-server";
import { atLeast, levelFor } from "@/lib/access";
import { menuCache } from "@/lib/api/hot-cache";
import { saveReferralSetting } from "@/lib/shop/referral";

/** Refer & Earn: the amounts and whether it runs. Needs edit on the online shop. */
export async function saveReferralAction(v: { enabled: boolean; referrerAmount: string; friendAmount: string; minOrder: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  const me = await userFromToken((await cookies()).get("session")?.value);
  if (!me || !atLeast(levelFor(me, "shop"), "edit")) return { ok: false, error: "You do not have permission to change this." };
  const n = (s: string) => (String(s).trim() === "" ? NaN : Math.round(Number(String(s).replace(/[,\s₹]/g, "")) * 100) / 100);
  const referrerAmount = n(v.referrerAmount), friendAmount = n(v.friendAmount), minOrder = n(v.minOrder);
  if (![referrerAmount, friendAmount].every((x) => x >= 0 && x <= 5000)) return { ok: false, error: "The rewards must be ₹0 to ₹5,000." };
  if (!(minOrder >= 0 && minOrder <= 100000)) return { ok: false, error: "The minimum order must be ₹0 to ₹1,00,000." };
  if (v.enabled && referrerAmount + friendAmount === 0) return { ok: false, error: "Set at least one reward above ₹0 before switching it on." };
  await saveReferralSetting({ enabled: !!v.enabled, referrerAmount, friendAmount, minOrder }, me.name);
  menuCache.clear(); // the app reads the offer with the menu
  revalidatePath("/shop-orders/referrals");
  return { ok: true };
}
