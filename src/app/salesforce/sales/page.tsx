import Link from "next/link";
import { BarChart3 } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { KIND_LABEL, SalesCut } from "@/components/salesforce/sections";
import { one } from "@/lib/db";
import { GROUPS, salesChoices, type Group, type Kind, type PlacedBy, type SalesFilter } from "@/lib/salesforce/report";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

type Params = { from?: string; to?: string; kind?: string; by?: string; officer?: string; firm?: string; product?: string; category?: string; placed?: string };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Salesforce > Sales: every order cut every way - by distributor, retailer, product, category, day, month, sales officer
 * or who placed it - over any dates, with distributor and retailer orders apart (or together). Each row drills in.
 */
export default async function SalesPage({ searchParams }: { searchParams: Promise<Params> }) {
  const sp = await searchParams;
  const today = (await one<{ d: string }>(`select (now() at time zone 'Asia/Kolkata')::date::text as d`))!.d;
  const monthStart = `${today.slice(0, 8)}01`;
  const from = sp.from && DATE.test(sp.from) ? sp.from : monthStart;
  const to = sp.to && DATE.test(sp.to) ? sp.to : today;
  const kind: Kind = sp.kind === "retailer" || sp.kind === "all" ? sp.kind : "distributor";
  const group: Group = (GROUPS as readonly string[]).includes(sp.by ?? "") ? (sp.by as Group) : "distributor";
  const placed = sp.placed === "officer" || sp.placed === "party" || sp.placed === "office" ? (sp.placed as PlacedBy) : null;
  const filter: SalesFilter = { from, to, kind, officer: sp.officer || null, firm: sp.firm || null, product: sp.product || null, category: sp.category || null, placedBy: placed };
  const choices = await salesChoices();

  const current: Record<string, string | null> = { from, to, kind, by: group, officer: filter.officer ?? null, firm: filter.firm ?? null, product: filter.product ?? null, category: filter.category ?? null, placed };
  const href = (patch: Record<string, string | null>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...current, ...patch })) if (v) q.set(k, v);
    return `/salesforce/sales?${q.toString()}`;
  };
  const range = (f: string, t: string) => href({ from: f, to: t });
  const shift = (d: string, days: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + days); return x.toISOString().slice(0, 10); };
  const lastMonthEnd = shift(monthStart, -1);
  const lastMonthStart = `${lastMonthEnd.slice(0, 8)}01`;
  const fy = Number(today.slice(5, 7)) >= 4 ? `${today.slice(0, 4)}-04-01` : `${Number(today.slice(0, 4)) - 1}-04-01`;
  const presets: Array<[string, string, string]> = [
    ["Today", today, today], ["Last 7 days", shift(today, -6), today], ["This month", monthStart, today],
    ["Last month", lastMonthStart, lastMonthEnd], ["This year (FY)", fy, today],
  ];

  // what is narrowed, as removable chips
  const name = (list: Array<{ uid?: string; sku?: string; name: string }>, v: string | null) => list.find((x) => (x.uid ?? x.sku) === v)?.name ?? v;
  const chips: Array<[string, string, string]> = [
    ...(filter.officer ? [["officer", "Officer", name(choices.officers, filter.officer)!] as [string, string, string]] : []),
    ...(filter.firm ? [["firm", "Distributor", name(choices.firms, filter.firm)!] as [string, string, string]] : []),
    ...(filter.category ? [["category", "Category", filter.category] as [string, string, string]] : []),
    ...(filter.product ? [["product", "Product", name(choices.products, filter.product)!] as [string, string, string]] : []),
    ...(placed ? [["placed", "Placed by", { officer: "Sales officer", party: "Party's own app", office: "Office" }[placed]] as [string, string, string]] : []),
  ];
  const select = "h-8 max-w-52 rounded-md border border-border bg-background px-2 text-[13px]";

  return (
    <div className="flex flex-1 flex-col bg-background p-4 md:p-6">
      <div className="w-full space-y-5">
        <PageHeader icon={BarChart3} title="Sales"
          subtitle="Orders cut every way: by distributor, retailer, product, category, date, sales officer or who placed them. Distributor and retailer orders are kept apart; a retailer's order sits under the distributor that serves it." />

        <nav className="flex flex-wrap gap-1.5">
          {(Object.keys(KIND_LABEL) as Kind[]).map((k) => (
            <Link key={k} href={href({ kind: k })}
              className={cn("rounded-lg border px-3 py-1.5 text-[13px] font-medium", k === kind ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted")}>
              {KIND_LABEL[k]}
            </Link>
          ))}
        </nav>

        <div className="flex flex-wrap items-center gap-2">
          {presets.map(([l, f, t]) => (
            <Link key={l} href={range(f, t)} className={cn("rounded-full px-2.5 py-1 text-[12px]", from === f && to === t ? "bg-muted font-medium text-foreground" : "text-foreground/70 hover:bg-muted")}>{l}</Link>
          ))}
        </div>

        <form action="/salesforce/sales" className="flex flex-wrap items-center gap-2 text-[13px]">
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="by" value={group} />
          <input type="date" name="from" defaultValue={from} max={today} className="h-8 rounded-md border border-border bg-background px-2" />
          <span className="text-foreground/60">to</span>
          <input type="date" name="to" defaultValue={to} max={today} className="h-8 rounded-md border border-border bg-background px-2" />
          <select name="officer" defaultValue={filter.officer ?? ""} className={select}>
            <option value="">Every sales officer</option>
            {choices.officers.map((o) => <option key={o.uid} value={o.uid}>{o.name}</option>)}
          </select>
          <select name="firm" defaultValue={filter.firm ?? ""} className={select}>
            <option value="">Every distributor</option>
            {choices.firms.map((o) => <option key={o.uid} value={o.uid}>{o.name}</option>)}
          </select>
          <select name="category" defaultValue={filter.category ?? ""} className={select}>
            <option value="">Every category</option>
            {choices.categories.map((o) => <option key={o.name} value={o.name}>{o.name}</option>)}
          </select>
          <select name="product" defaultValue={filter.product ?? ""} className={select}>
            <option value="">Every product</option>
            {choices.products.map((o) => <option key={o.sku} value={o.sku}>{o.name}</option>)}
          </select>
          <select name="placed" defaultValue={placed ?? ""} className={select}>
            <option value="">Placed by anyone</option>
            <option value="officer">Placed by a sales officer</option>
            <option value="party">Placed in the party&apos;s own app</option>
            <option value="office">Placed by the office</option>
          </select>
          <button className="h-8 rounded-md border border-border px-3 hover:bg-muted">Show</button>
        </form>

        {chips.length ? (
          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            {chips.map(([k, l, v]) => (
              <Link key={k} href={href({ [k]: null })} className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 hover:bg-muted">
                <span className="text-foreground/60">{l}:</span> <span className="font-medium">{v}</span> <span aria-hidden className="text-foreground/50">×</span>
              </Link>
            ))}
            <Link href={href({ officer: null, firm: null, category: null, product: null, placed: null })} className="text-foreground/60 hover:underline">Clear all</Link>
          </div>
        ) : null}

        <SalesCut filter={filter} group={group} href={href}
          drill={{
            distributor: { key: "firm", next: "product" },
            officer: { key: "officer", next: "distributor" },
            category: { key: "category", next: "product" },
            product: { key: "product", next: "distributor" },
            placedBy: { key: "placed", next: "distributor" },
          }} />
      </div>
    </div>
  );
}
