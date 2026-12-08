"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { userFromToken } from "@/lib/access-server";
import { atLeast, levelFor } from "@/lib/access";
import { one } from "@/lib/db";
import { readStatement, saveStatement, takesStatement } from "@/lib/tally/party-statement";

/** Uploads the party's own statement of account (Reliance's SAP file): it replaces the one before. */
export async function uploadStatementAction(form: FormData) {
  const uid = String(form.get("uid") ?? "");
  const back = (q: string) => redirect(`/customers/firm/${uid}?tab=bills&${q}`);
  const me = await userFromToken((await cookies()).get("session")?.value);
  if (!me || !atLeast(levelFor(me, "customers"), "edit")) back("stmt=" + encodeURIComponent("You can't upload here."));
  const firm = /^[0-9a-f-]{36}$/i.test(uid) ? await one<{ tally_name: string | null }>(`select tally_name from fp_firm where uid = $1`, [uid]) : null;
  if (!firm || !takesStatement(firm.tally_name)) back("stmt=" + encodeURIComponent("A statement can only be uploaded for Reliance."));
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) back("stmt=" + encodeURIComponent("Pick the statement file (.xlsx)."));
  let msg: string;
  try {
    const lines = await readStatement(await (file as File).arrayBuffer());
    await saveStatement(firm!.tally_name!, (file as File).name, lines, me!.email);
    msg = `Statement uploaded: ${lines.length.toLocaleString("en-IN")} lines.`;
  } catch (e) {
    msg = e instanceof Error ? e.message : "The file could not be read.";
  }
  back("stmt=" + encodeURIComponent(msg));
}
