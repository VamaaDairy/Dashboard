"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { userFromToken } from "@/lib/access-server";
import { atLeast, levelFor } from "@/lib/access";
import { copyTargets, setTarget } from "@/lib/salesforce/targets";

/** Target changes need edit access to Salesforce > Targets. */
async function editor() {
  const me = await userFromToken((await cookies()).get("session")?.value);
  return me && atLeast(levelFor(me, "salesforce.targets"), "edit") ? me.name || me.email : null;
}
const NO = { ok: false as const, error: "You do not have permission to set targets." };

export async function saveTargetAction(staffUid: string, month: string, value: number | null): Promise<{ ok: true } | { ok: false; error: string }> {
  const who = await editor();
  if (!who) return NO;
  try {
    await setTarget(staffUid, month, value, who);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not save." };
  }
  revalidatePath("/salesforce", "layout");
  return { ok: true };
}

export async function copyTargetsAction(month: string): Promise<{ ok: true; copied: number } | { ok: false; error: string }> {
  const who = await editor();
  if (!who) return NO;
  const copied = await copyTargets(month, who);
  revalidatePath("/salesforce", "layout");
  return { ok: true, copied };
}
