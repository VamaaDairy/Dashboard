import { cookies } from "next/headers";
import { Target } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { Designation, MonthPicker, inr } from "@/components/salesforce/parts";
import { userFromToken } from "@/lib/access-server";
import { atLeast, levelFor } from "@/lib/access";
import { monthStart, salesTree } from "@/lib/salesforce/targets";
import { cn } from "@/lib/utils";
import { CopyLastMonth, TargetInput } from "./editors";

export const dynamic = "force-dynamic";

/**
 * Salesforce > Targets: a ₹ target per person for a month, in the reporting tree. A manager's team total (them and
 * everyone under them) shows beside their own. Officers see theirs in the Gaia Salesforce app.
 */
export default async function TargetsPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const month = monthStart((await searchParams).month);
  const me = await userFromToken((await cookies()).get("session")?.value);
  const canEdit = !!me && atLeast(levelFor(me, "salesforce.targets"), "edit");
  const people = await salesTree(month);
  const total = people.reduce((a, p) => a + (p.target ?? 0), 0);
  const th = "px-3 py-2 text-left text-[12px] font-medium text-tertiary-foreground";
  const td = "px-3 py-2 align-middle";

  return (
    <div className="flex flex-1 flex-col bg-background p-4 md:p-6">
      <div className="w-full space-y-4">
        <PageHeader icon={Target} title="Targets" subtitle="Monthly sales target (₹) for each person. It counts their distributors' orders; officers see it in the Gaia Salesforce app." />
        <div className="flex flex-wrap items-center gap-4">
          <MonthPicker month={month} href={(m) => `/salesforce/targets?month=${m.slice(0, 7)}`} />
          {canEdit ? <CopyLastMonth month={month} /> : null}
          <span className="text-[13px] text-foreground/70">All targets: <span className="font-medium text-foreground">{inr(total)}</span></span>
          <Link href={`/salesforce?month=${month.slice(0, 7)}`} className="text-[13px] text-primary hover:underline">See progress →</Link>
        </div>
        {people.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse text-[14px]">
              <thead className="border-b border-border">
                <tr>
                  <th className={th}>Person</th>
                  <th className={th}>Target</th>
                  <th className={cn(th, "text-right")}>Team total</th>
                  <th className={cn(th, "text-right")}>Achieved so far</th>
                </tr>
              </thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.uid} className="border-b border-border/60">
                    <td className={td}>
                      <div className="flex items-center gap-2" style={{ paddingLeft: p.depth * 22 }}>
                        {p.depth ? <span className="text-foreground/30">└</span> : null}
                        <Link href={`/employees/staff/${p.uid}`} className="font-medium text-foreground hover:underline">{p.name}</Link>
                        <Designation>{p.designation}</Designation>
                      </div>
                    </td>
                    <td className={td}>
                      {canEdit ? <TargetInput key={`${p.uid}${month}${p.target}`} staffUid={p.uid} month={month} value={p.target} /> : <span className="tabular-nums">{p.target !== null ? inr(p.target) : ""}</span>}
                    </td>
                    <td className={cn(td, "text-right tabular-nums text-foreground/70")}>{p.team ? `${inr(p.team.target)} · ${p.team.people} people` : ""}</td>
                    <td className={cn(td, "text-right tabular-nums")}>{p.achieved.value ? inr(p.achieved.value) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="py-10 text-center text-[14px] text-foreground/70">Nobody is in the sales team yet.</p>}
      </div>
    </div>
  );
}
