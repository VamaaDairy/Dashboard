import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Th, THead } from "@/components/tanks/ui";
import type { Cycle } from "@/lib/production/cycle";
import { formatNumber } from "@/lib/format";

const n = (v: number, d = 0) => formatNumber(v, d);
/** Up to one decimal, none when it is whole. */
const q = (v: number) => n(v, Math.abs(v % 1) < 0.05 ? 0 : 1);
const cell = (v: number, unit = "") => (Math.abs(v) < 0.05 ? "—" : `${q(v)}${unit ? ` ${unit}` : ""}`);
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const td = "num whitespace-nowrap px-3 py-1.5 text-right";
const plural = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;

/** Milk to truck in five steps, then product by product, then day by day. */
export function CycleReport({ c }: { c: Cycle }) {
  const { milk, tanks, production: made, packing, dispatch } = c;
  const steps = [
    { label: "Milk collected", href: "/procurement/vamaa", value: milk.litres, unit: "L",
      note: milk.litres ? `${plural(milk.farmers, "farmer")}${milk.fat === null ? "" : ` · fat ${n(milk.fat, 1)}%`}${milk.snf === null ? "" : ` · SNF ${n(milk.snf, 1)}%`}` : "" },
    { label: "Put into tanks", href: `/tanks?date=${c.to}`, value: tanks.in, unit: "L", note: tanks.in ? `${q(tanks.closing)} L in the tanks at the end` : "" },
    { label: "Used in batches", href: `/daily?date=${c.to}`, value: made.milk, unit: "L", entered: made.batches > 0,
      note: made.batches ? `${plural(made.batches, "batch", "batches")} · made ${made.made.filter((m) => m.qty > 0).map((m) => `${q(m.qty)} ${m.unit}`).join(" + ") || "not entered"}` : "" },
    { label: "Packed", href: `/daily/sku?date=${c.to}`, value: packing.pieces, unit: "pcs", note: packing.pieces ? plural(packing.skus, "product") : "" },
    { label: "Sent out", href: "/app-orders/dispatch", value: dispatch.pieces, unit: "pcs", entered: dispatch.orders > 0,
      note: dispatch.orders ? `${plural(dispatch.orders, "order")} · ${n(dispatch.delivered)} delivered` : "" },
  ];

  const checks: string[] = [];
  const noTank = milk.litres - tanks.fromCollection;
  if (milk.litres > 0 && noTank > 0.5) checks.push(`${q(noTank)} L of the milk collected has not been put into a tank.`);
  for (const p of c.products) {
    if (p.name === null) continue;
    if (p.notEntered) checks.push(`${p.name}: ${plural(p.notEntered, "batch", "batches")} used milk, but the quantity made is not entered.`);
    if (p.packed > p.made + 0.5) checks.push(`${p.name}: ${q(p.packed)} ${p.unit} packed, but only ${q(p.made)} ${p.unit} made in this period.`);
  }

  return (
    <div className="space-y-8">
      <ol className="flex flex-col gap-4 md:flex-row md:items-start md:gap-0 print:flex-row print:gap-0">
        {steps.map((s, i) => {
          const on = s.entered ?? s.value > 0;
          return (
            <li key={s.label} className="flex min-w-0 flex-1 items-start">
              {i ? <ArrowRight className="mx-3 mt-6 hidden h-4 w-4 shrink-0 text-tertiary-foreground md:block print:block" strokeWidth={1.5} /> : null}
              <Link href={s.href} className="min-w-0 hover:underline">
                <span className="block text-[12px] text-muted-foreground">{s.label}</span>
                {on ? (
                  <span className="num block whitespace-nowrap text-xl font-semibold text-foreground">{q(s.value)} <span className="text-[12px] font-normal text-muted-foreground">{s.unit}</span></span>
                ) : <span className="block text-sm leading-7 text-tertiary-foreground">No entry yet</span>}
                <span className="block text-[12px] text-muted-foreground">{s.note}</span>
              </Link>
            </li>
          );
        })}
      </ol>

      {checks.length ? (
        <div>
          <h2 className="text-sm font-semibold text-foreground">To check</h2>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13px] text-foreground">{checks.map((t) => <li key={t}>{t}</li>)}</ul>
        </div>
      ) : null}

      {c.products.length ? (
        <div>
          <h2 className="mb-2 text-sm font-semibold text-foreground">Product by product</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <THead><Th align="left">Product</Th><Th>Milk used</Th><Th>Made</Th><Th>Packed</Th><Th>Made, not packed</Th><Th>Pieces packed</Th><Th>Pieces sent out</Th></THead>
              {c.products.map((p) => (
                <tbody key={p.name ?? "other"} className="border-b border-border">
                  <tr className="font-semibold text-foreground">
                    <td className="px-3 py-1.5">{p.name ?? "Other products"}{p.batches > 1 ? <span className="font-normal text-muted-foreground"> · {p.batches} batches</span> : null}</td>
                    <td className={td}>{cell(p.milk, "L")}</td>
                    <td className={td}>{cell(p.made, p.unit)}</td>
                    <td className={td}>{p.name === null ? "—" : cell(p.packed, p.unit)}</td>
                    <td className={td}>{p.made > p.packed ? cell(p.made - p.packed, p.unit) : "—"}</td>
                    <td className={td}>{cell(p.skus.reduce((t, s) => t + s.packed, 0))}</td>
                    <td className={td}>{cell(p.skus.reduce((t, s) => t + s.dispatched, 0))}</td>
                  </tr>
                  {p.skus.map((s) => (
                    <tr key={s.code} className="text-muted-foreground">
                      <td className="py-1 pl-8 pr-3" colSpan={5}>{s.label.name}{s.label.qty ? ` ${s.label.qty} ${s.label.unit ?? ""}` : ""}</td>
                      <td className={td}>{cell(s.packed)}</td>
                      <td className={td}>{cell(s.dispatched)}</td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        </div>
      ) : null}

      {c.from !== c.to && c.days.length ? (
        <div>
          <h2 className="mb-2 text-sm font-semibold text-foreground">Day by day</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <THead><Th align="left">Day</Th><Th>Collected, L</Th><Th>Into tanks, L</Th><Th>Used, L</Th><Th>Batches</Th><Th>Packed, pcs</Th><Th>Orders sent out</Th></THead>
              <tbody>
                {c.days.map((d) => (
                  <tr key={d.day} className="border-b border-border">
                    <td className="whitespace-nowrap px-3 py-1.5"><Link href={`/?from=${d.day}&to=${d.day}`} className="hover:underline">{day(d.day)}</Link></td>
                    {[d.collected, d.intoTanks, d.used, d.batches, d.packed, d.dispatched].map((v, i) => <td key={i} className={td}>{cell(v)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}
