import Link from "next/link";
import type { SalesReturn } from "@/lib/cn/sales-return";
import { dmy, rupees } from "@/lib/cn/sop";

/** The sales return as Tally will book it: party ledger, the invoice it is against, each item at Tally's unit and rate, tax and total. */
export function SalesReturnView({ r, xmlAt, inTallyAt }: { r: SalesReturn; xmlAt: string | null; inTallyAt: string | null }) {
  const cell = "px-2 py-1.5";
  return (
    <div className="space-y-3 text-[13px]">
      <div className="flex flex-wrap gap-x-6 gap-y-1">
        <span><span className="text-tertiary-foreground">Number </span><span className="font-medium">{r.number ?? "given when finance confirms it"}</span>{r.date ? ` · ${dmy(r.date)}` : ""}</span>
        <span><span className="text-tertiary-foreground">To ledger </span><span className="font-medium">{r.ledger || "none"}</span></span>
        <span><span className="text-tertiary-foreground">Against </span><span className="font-medium">{r.against ?? "on account (no invoice found)"}</span></span>
      </div>
      {r.issues.length ? <div className="rounded-md border border-border-warning bg-warning/10 px-3 py-2">{r.issues.map((x) => <div key={x}>{x}</div>)}</div> : null}
      <table className="w-full">
        <thead className="text-left text-[12px] text-tertiary-foreground">
          <tr><th className={cell}>Tally item</th><th className={`${cell} text-right`}>Qty</th><th className={`${cell} text-right`}>Rate</th><th className={`${cell} text-right`}>Amount</th></tr>
        </thead>
        <tbody>
          {r.lines.map((l) => (
            <tr key={`${l.item}${l.rate}`}>
              <td className={cell}>{l.item}<div className="text-[12px] text-tertiary-foreground">{l.name} · {l.pieces} pcs · {l.ledger} · GST {l.gst}%</div></td>
              <td className={`${cell} text-right tabular-nums`}>{Number(l.qty.toFixed(3))} {l.unit}</td>
              <td className={`${cell} text-right tabular-nums`}>{rupees(l.rate)}/{l.unit}</td>
              <td className={`${cell} text-right tabular-nums`}>{rupees(l.amount)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className="tabular-nums">
          <tr><td className={cell} colSpan={3}>Taxable</td><td className={`${cell} text-right`}>{rupees(r.taxable)}</td></tr>
          {r.igst ? <tr><td className={cell} colSpan={3}>IGST</td><td className={`${cell} text-right`}>{rupees(r.igst)}</td></tr>
            : <><tr><td className={cell} colSpan={3}>CGST</td><td className={`${cell} text-right`}>{rupees(r.cgst)}</td></tr><tr><td className={cell} colSpan={3}>SGST</td><td className={`${cell} text-right`}>{rupees(r.sgst)}</td></tr></>}
          {r.roundoff ? <tr><td className={cell} colSpan={3}>Round off</td><td className={`${cell} text-right`}>{rupees(r.roundoff)}</td></tr> : null}
          <tr className="font-semibold"><td className={cell} colSpan={3}>Sales return total</td><td className={`${cell} text-right`}>{rupees(r.total)}</td></tr>
        </tfoot>
      </table>
      <div className="text-[12px] text-tertiary-foreground">Narration: {r.narration}</div>
      {r.number ? (
        <div className="text-[12px]">
          {inTallyAt ? <span className="font-medium text-foreground">Booked in Tally</span> : xmlAt ? "Tally file downloaded - waiting to see it in Tally" : "Not downloaded for Tally yet"}
          {" · "}<Link href="/cn/returns" className="text-primary underline-offset-2 hover:underline">Sales returns → Tally file</Link>
        </div>
      ) : null}
    </div>
  );
}
