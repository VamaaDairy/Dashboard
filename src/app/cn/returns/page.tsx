import Link from "next/link";
import { FileDown } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { issuedReturns } from "@/lib/cn/sales-return";
import { dmy, rupees } from "@/lib/cn/sop";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const STATES = [
  { key: "new", label: "Not downloaded" },
  { key: "downloaded", label: "Downloaded, not yet in Tally" },
  { key: "in_tally", label: "Booked in Tally" },
  { key: "", label: "All" },
] as const;

/**
 * Complaints > Sales returns: every sales return made from a complaint's products, with its Tally file. Tick the ones to
 * import and download one file of Sales Return vouchers; import it in Tally yourself. Once the Tally copy shows the SR
 * number, the return is marked booked and its complaint closes.
 */
export default async function SalesReturnsPage({ searchParams }: { searchParams: Promise<{ state?: string; from?: string; to?: string }> }) {
  const sp = await searchParams;
  const state = (["new", "downloaded", "in_tally"] as const).find((s) => s === sp.state) ?? (sp.state === "" ? null : sp.state === undefined ? "new" : null);
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  const from = sp.from && DATE.test(sp.from) ? sp.from : null;
  const to = sp.to && DATE.test(sp.to) ? sp.to : null;
  const rows = await issuedReturns({ state, from, to });
  const total = rows.reduce((a, r) => a + r.value, 0);
  const th = "px-3 py-2 text-left text-[12px] font-medium text-tertiary-foreground";
  const td = "px-3 py-2.5 align-top text-[13px]";
  const href = (s: string) => {
    const q = new URLSearchParams({ state: s });
    if (from) q.set("from", from);
    if (to) q.set("to", to);
    return `/cn/returns?${q.toString()}`;
  };

  return (
    <div className="flex flex-1 flex-col bg-background p-4 md:p-6">
      <div className="mx-auto w-full max-w-7xl space-y-5">
        <PageHeader icon={FileDown} title="Sales returns"
          subtitle="Sales returns made from complaints, ready for Tally. Tick them and download one Tally file of Sales Return vouchers, then import it in Tally. Nothing is sent to Tally from here." />

        <div className="flex flex-wrap items-center gap-2">
          {STATES.map((s) => (
            <Link key={s.key} href={href(s.key)}
              className={cn("rounded-full border px-3 py-1 text-[13px]", (state ?? "") === s.key ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted")}>
              {s.label}
            </Link>
          ))}
          <form action="/cn/returns" className="ml-auto flex items-center gap-1.5 text-[13px]">
            <input type="hidden" name="state" value={state ?? ""} />
            <input type="date" name="from" defaultValue={from ?? ""} className="h-8 rounded-md border border-border bg-background px-2" />
            <span className="text-tertiary-foreground">to</span>
            <input type="date" name="to" defaultValue={to ?? ""} className="h-8 rounded-md border border-border bg-background px-2" />
            <button className="h-8 rounded-md border border-border px-2.5 hover:bg-muted">Show</button>
          </form>
        </div>

        {rows.length ? (
          <form action="/cn/returns/xml" className="space-y-3">
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full border-collapse">
                <thead className="bg-muted/60">
                  <tr>
                    <th className={`${th} w-8`} />
                    <th className={th}>Sales return</th>
                    <th className={th}>Customer</th>
                    <th className={th}>Against invoice</th>
                    <th className={th}>Products</th>
                    <th className={`${th} text-right`}>Value</th>
                    <th className={th}>Tally</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="border-t border-border">
                      <td className={td}>{r.inTallyAt ? null : <input type="checkbox" name="id" value={r.id} defaultChecked={!r.xmlAt} aria-label={`Include ${r.number}`} />}</td>
                      <td className={td}>
                        <div className="font-medium">{r.number}</div>
                        <div className="text-[12px] text-tertiary-foreground">{dmy(r.date)} · <Link href={`/cn/${r.id}`} className="hover:underline">{r.complaintNo}</Link></div>
                      </td>
                      <td className={td}>{r.customer}<div className="text-[12px] text-tertiary-foreground">{r.sr.ledger}</div></td>
                      <td className={td}>{r.against ?? <span className="text-tertiary-foreground">On account</span>}</td>
                      <td className={td}>{r.sr.lines.map((l) => <div key={`${l.item}${l.rate}`}>{l.item} · {Number(l.qty.toFixed(3))} {l.unit}</div>)}</td>
                      <td className={`${td} text-right tabular-nums`}>{rupees(r.value)}</td>
                      <td className={`${td} text-[12px]`}>{r.inTallyAt ? "Booked" : r.xmlAt ? "Downloaded" : "Not downloaded"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[13px]">
              <button className="inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-4 font-medium text-primary-foreground hover:bg-primary/90">
                <FileDown className="size-4" /> Download Tally file
              </button>
              <span className="text-tertiary-foreground">{rows.length} sales return{rows.length === 1 ? "" : "s"} · {rupees(total)}. In Tally: Import → Vouchers, pick this file.</span>
            </div>
          </form>
        ) : <p className="py-10 text-center text-[14px] text-tertiary-foreground">No sales returns here.</p>}
      </div>
    </div>
  );
}
