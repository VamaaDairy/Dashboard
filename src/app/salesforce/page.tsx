import Link from "next/link";
import { cookies } from "next/headers";
import { Network } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Designation, MonthPicker, Progress, inr } from "@/components/salesforce/parts";
import { userFromToken } from "@/lib/access-server";
import { atLeast, levelFor } from "@/lib/access";
import { monthStart, salesTree } from "@/lib/salesforce/targets";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

/**
 * Salesforce > Sales team: everyone in the sales team by reporting line, each with the month's target against their
 * distributors' orders (retailer orders beside it, not counted) and today's day; a manager also with the team total.
 */
export default async function SalesTeamPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const month = monthStart((await searchParams).month);
  const me = await userFromToken((await cookies()).get("session")?.value);
  const canSet = !!me && atLeast(levelFor(me, "salesforce.targets"), "edit");
  const people = await salesTree(month);
  const th = "px-3 py-2 text-left text-[12px] font-medium text-tertiary-foreground";
  const td = "px-3 py-2.5 align-top";

  return (
    <div className="flex flex-1 flex-col bg-background p-4 md:p-6">
      <div className="w-full space-y-4">
        <PageHeader
          icon={Network}
          title="Sales team"
          subtitle="By reporting line. Achieved counts their distributors' orders, whether the officer or the distributor placed them. Retailer orders are shown apart and do not count."
          actions={canSet ? <Link href={`/salesforce/targets?month=${month.slice(0, 7)}`} className={buttonVariants({ variant: "outline" })}>Set targets</Link> : null}
        />
        <MonthPicker month={month} href={(m) => `/salesforce?month=${m.slice(0, 7)}`} />
        {people.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] border-collapse text-[14px]">
              <thead className="border-b border-border">
                <tr>
                  <th className={th}>Person</th>
                  <th className={cn(th, "text-right")}>Target</th>
                  <th className={cn(th, "text-right")}>Achieved</th>
                  <th className={th}></th>
                  <th className={cn(th, "text-right")}>Retailer orders</th>
                  <th className={th}>Today</th>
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
                      {p.team ? (
                        <div className="mt-1 text-[12px] text-foreground/70" style={{ paddingLeft: p.depth * 22 + (p.depth ? 18 : 0) }}>
                          Team of {p.team.people}: {p.team.target ? `${inr(p.team.value)} of ${inr(p.team.target)}` : inr(p.team.value)}
                          {p.team.target ? ` · ${Math.round((p.team.value / p.team.target) * 100)}%` : ""}
                        </div>
                      ) : null}
                    </td>
                    <td className={cn(td, "text-right tabular-nums")}>{p.target !== null ? inr(p.target) : ""}</td>
                    <td className={cn(td, "text-right tabular-nums")}>
                      {p.achieved.value ? inr(p.achieved.value) : ""}
                      {p.achieved.orders ? <div className="text-[12px] text-foreground/60">{p.achieved.orders} orders</div> : null}
                    </td>
                    <td className={td}>{p.sales ? <Progress value={p.achieved.value} target={p.target} /> : null}</td>
                    <td className={cn(td, "text-right tabular-nums text-foreground/70")}>{p.achieved.retailValue ? inr(p.achieved.retailValue) : ""}</td>
                    <td className={cn(td, "text-[13px] text-foreground/70")}>
                      {p.today.dayStarted ? `In at ${time(p.today.dayStarted)}` : p.sales ? "Not started" : ""}
                      {p.today.visits ? ` · ${p.today.visits} visits (${p.today.verified} on location)` : ""}
                      {p.today.ordered ? ` · ${p.today.ordered} distributors ordered` : ""}
                    </td>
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
