"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { userFromToken } from "@/lib/access-server";
import { atLeast, levelFor } from "@/lib/access";
import { adjustWallet, depositToWallet } from "@/lib/shop/wallet";

/** The office adds money to (or deducts it from) a customer's Gaia wallet, with a reason. Needs edit on D2C customers. */
export async function adjustWalletAction(customerId: number, amount: string, reason: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const me = await userFromToken((await cookies()).get("session")?.value);
  if (!me || !atLeast(levelFor(me, "d2c.customers"), "edit")) return { ok: false, error: "You do not have permission to change wallets." };
  const n = Number(String(amount).replace(/[,\s₹]/g, ""));
  const r = await adjustWallet(customerId, Math.round(n * 100) / 100, reason, me.name);
  if (!r.ok) return r;
  revalidatePath(`/d2c/customers/${customerId}`);
  return { ok: true };
}

/** Money the customer handed to Gaia (cash, UPI, cheque) goes into their wallet. Needs edit on D2C customers. */
export async function depositWalletAction(customerId: number, amount: string, mode: string, receipt: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const me = await userFromToken((await cookies()).get("session")?.value);
  if (!me || !atLeast(levelFor(me, "d2c.customers"), "edit")) return { ok: false, error: "You do not have permission to change wallets." };
  const n = Number(String(amount).replace(/[,\s₹]/g, ""));
  const r = await depositToWallet(customerId, Math.round(n * 100) / 100, mode, receipt, me.name);
  if (!r.ok) return r;
  revalidatePath(`/d2c/customers/${customerId}`);
  return { ok: true };
}
