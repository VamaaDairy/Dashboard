"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { updateLines } from "@/app/cn/actions";
import { PRODUCT_ISSUES, rupees } from "@/lib/cn/sop";

type L = { sku: string; name: string; qty: number; unitPrice: number; value: number; issue?: string | null };

/**
 * The products a complaint is about, each with its quantity and issue. Before the sales return is recommended the office
 * can correct a quantity (never above the order) or an issue, or drop a product; the change is logged.
 */
export function ComplaintLines({ id, lines, fallbackIssue, editable }: { id: string; lines: L[]; fallbackIssue: string; editable: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState(lines.map((l) => ({ ...l, issue: l.issue ?? fallbackIssue, keep: true })));
  const [remark, setRemark] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const total = rows.filter((r) => r.keep).reduce((a, r) => a + r.qty * r.unitPrice, 0);
  const cell = "px-2 py-1.5 align-middle";
  const ctl = "h-8 rounded-md border border-input bg-card px-2 text-[13px]";

  const save = () => start(async () => {
    const r = await updateLines(id, rows.filter((x) => x.keep).map((x) => ({ sku: x.sku, qty: Number(x.qty), issue: x.issue })), remark);
    if (!r.ok) { setError(r.error); return; }
    setError(null); setEditing(false); router.refresh();
  });

  return (
    <div className="space-y-2">
      <table className="w-full text-[13px]">
        <thead className="text-left text-[12px] text-tertiary-foreground">
          <tr><th className={cell}>Product</th><th className={cell}>Issue</th><th className={`${cell} text-right`}>Qty</th><th className={`${cell} text-right`}>Rate</th><th className={`${cell} text-right`}>Value</th>{editing ? <th /> : null}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.sku} className={r.keep ? "" : "opacity-40"}>
              <td className={cell}>{r.name}</td>
              <td className={cell}>
                {editing ? (
                  <select className={ctl} value={r.issue ?? ""} disabled={!r.keep} onChange={(e) => setRows((x) => x.map((y, j) => (j === i ? { ...y, issue: e.target.value } : y)))}>
                    {[...new Set([...PRODUCT_ISSUES, r.issue ?? ""])].filter(Boolean).map((o) => <option key={o}>{o}</option>)}
                  </select>
                ) : r.issue}
              </td>
              <td className={`${cell} text-right tabular-nums`}>
                {editing ? <input className={`${ctl} w-20 text-right`} inputMode="decimal" value={r.qty} disabled={!r.keep}
                  onChange={(e) => setRows((x) => x.map((y, j) => (j === i ? { ...y, qty: Number(e.target.value) || 0 } : y)))} /> : r.qty}
              </td>
              <td className={`${cell} text-right tabular-nums text-tertiary-foreground`}>{rupees(r.unitPrice)}</td>
              <td className={`${cell} text-right tabular-nums`}>{rupees(Math.round(r.qty * r.unitPrice * 100) / 100)}</td>
              {editing ? <td className={cell}><button type="button" className="text-[12px] text-tertiary-foreground hover:underline" onClick={() => setRows((x) => x.map((y, j) => (j === i ? { ...y, keep: !y.keep } : y)))}>{r.keep ? "Remove" : "Keep"}</button></td> : null}
            </tr>
          ))}
        </tbody>
        <tfoot><tr className="font-medium"><td className={cell} colSpan={4}>Claim</td><td className={`${cell} text-right tabular-nums`}>{rupees(Math.round(total * 100) / 100)}</td>{editing ? <td /> : null}</tr></tfoot>
      </table>
      {editable && !editing ? <Button variant="outline" size="sm" onClick={() => setEditing(true)}>Correct products</Button> : null}
      {editing ? (
        <div className="flex flex-wrap items-center gap-2">
          <input className={`${ctl} min-w-64 flex-1`} placeholder="Why (shown in the history)" value={remark} onChange={(e) => setRemark(e.target.value)} />
          <Button size="sm" disabled={pending} onClick={save}>Save</Button>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => { setEditing(false); setRows(lines.map((l) => ({ ...l, issue: l.issue ?? fallbackIssue, keep: true }))); }}>Cancel</Button>
          {error ? <span role="alert" className="flex items-center gap-1.5 text-[13px] font-medium text-destructive"><AlertCircle className="size-4" />{error}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
