"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { FileDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { addDays } from "@/lib/dates";

/** The report's period (a day, the last 7 days, the month, or any dates) and its PDF button. */
export function CycleBar({ from, to, today }: { from: string; to: string; today: string }) {
  const router = useRouter();
  const go = (f: string, t: string) => router.push(`/?from=${f}&to=${t}`);
  const presets: [string, string, string][] = [
    ["Today", today, today],
    ["Yesterday", addDays(today, -1), addDays(today, -1)],
    ["Last 7 days", addDays(today, -6), today],
    ["This month", `${today.slice(0, 8)}01`, today],
  ];
  const input = "rounded-lg border border-border bg-background px-2 py-1 text-[13px] text-foreground";
  return (
    <div className="flex flex-wrap items-center gap-2">
      {presets.map(([label, f, t]) => (
        <Button key={label} size="sm" variant={from === f && to === t ? "default" : "outline"} onClick={() => go(f, t)}>{label}</Button>
      ))}
      <input type="date" value={from} max={today} onChange={(e) => e.target.value && go(e.target.value, e.target.value > to ? e.target.value : to)} className={input} aria-label="From" />
      <span className="text-[12px] text-muted-foreground">to</span>
      <input type="date" value={to} max={today} onChange={(e) => e.target.value && go(e.target.value < from ? e.target.value : from, e.target.value)} className={input} aria-label="To" />
    </div>
  );
}

/** Opens the print dialog with only the report on the page, to print or "Save as PDF". */
export function CyclePdfButton({ title, children }: { title: string; children: React.ReactNode }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!on) return;
    const before = document.title;
    document.title = title;
    document.body.classList.add("cycle-printing");
    const done = () => setOn(false);
    window.addEventListener("afterprint", done, { once: true });
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => window.print()); });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("afterprint", done);
      document.body.classList.remove("cycle-printing");
      document.title = before;
    };
  }, [on, title]);
  return (
    <>
      <Button variant="outline" onClick={() => setOn(true)} disabled={on}><FileDown /> PDF</Button>
      {on ? createPortal(
        <div id="cycle-print" className="hidden print:block">
          <style>{`@page { size: A4 landscape; margin: 12mm; }
@media print { html, body { height: auto !important; overflow: visible !important; background: #fff !important; } body.cycle-printing > *:not(#cycle-print) { display: none !important; } }`}</style>
          {children}
        </div>, document.body) : null}
    </>
  );
}
