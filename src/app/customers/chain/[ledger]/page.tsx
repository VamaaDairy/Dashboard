import Link from "next/link";
import { notFound } from "next/navigation";
import { A, Card, Empty, Header, Stats, Table, Tabs, Tag, ago, day, rs, rsShort, td, tdNum, when } from "@/components/profile/parts";
import { SalesCut } from "@/components/salesforce/sections";
import { TeamMap } from "@/components/salesforce/TeamMap";
import { placedVia } from "@/app/app-orders/parts";
import { chainProfile } from "@/lib/customers/chains";
import type { Group } from "@/lib/salesforce/report";

export const dynamic = "force-dynamic";

const TABS = ["stores", "orders", "sales"] as const;
type Tab = (typeof TABS)[number];
const SALES_CUTS: readonly Group[] = ["retailer", "product", "category", "day", "month", "placedBy"];

/**
 * A chain (D-Mart / Avenue Supermarts, Anantra Mart ...): every store of one customer billed together to one Tally
 * ledger. The stores side by side, their orders together with each store marked, and their sales cut by store,
 * product, category or date. Each store keeps its own profile, orders and bills.
 */
export default async function ChainPage({ params, searchParams }: {
  params: Promise<{ ledger: string }>;
  searchParams: Promise<{ tab?: string; by?: string; from?: string; to?: string; product?: string; category?: string }>;
}) {
  const ledger = decodeURIComponent((await params).ledger);
  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(sp.tab ?? "") ? (sp.tab as Tab) : "stores";
  const c = await chainProfile(ledger);
  if (!c) notFound();
  const base = `/customers/chain/${encodeURIComponent(ledger)}`;
  const active = c.stores.filter((s) => s.active);
  const firstWithLedger = active[0] ?? c.stores[0];
  const pins = active.filter((s) => s.lat !== null && s.lng !== null).map((s) => ({ name: s.name, lat: s.lat!, lng: s.lng!, note: [s.city, s.lastOrder ? `last order ${day(s.lastOrder)}` : "no orders yet"].filter(Boolean).join(" · ") }));
  const storeName = new Map(c.stores.map((s) => [s.uid, s.name]));
  const busiest = active.slice().sort((a, b) => b.value90 - a.value90)[0];

  // the Sales tab: this month unless dates are given
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  const now = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const from = sp.from && DATE.test(sp.from) ? sp.from : `${now.slice(0, 8)}01`;
  const to = sp.to && DATE.test(sp.to) ? sp.to : now;
  const by: Group = SALES_CUTS.includes(sp.by as Group) ? (sp.by as Group) : "retailer";
  const cur: Record<string, string | null> = { tab: "sales", from, to, by, product: sp.product ?? null, category: sp.category ?? null };
  const salesHref = (patch: Record<string, string | null>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...cur, ...patch })) if (v) q.set(k, v);
    return `${base}?${q.toString()}`;
  };

  const main = (
    <>
      <Tabs base={base} on={tab} tabs={[
        { key: "stores", label: "Stores", count: c.totals.active },
        { key: "orders", label: "Orders", count: c.orders.length },
        { key: "sales", label: "Sales" },
      ]} />

      {tab === "stores" ? (
        <>
          <Card title="Stores" note="Each store orders on its own and gets its own bill; every bill goes to the chain's one Tally ledger">
            <Table head={["Store", "City", "Route (beat)", "Sales officer", "Orders, 90 days", "Value, 90 days", "Last order"]} right={[4, 5]}>
              {c.stores.map((s) => (
                <tr key={s.uid} className={s.active ? "" : "text-foreground/50"}>
                  <td className={td}>
                    <A href={`/customers/firm/${s.uid}`}>{s.name}</A>
                    <div className="text-[12px] text-foreground/60">{[s.code, s.active ? null : "inactive", s.priceList].filter(Boolean).join(" · ")}</div>
                  </td>
                  <td className={td}>{s.city}</td>
                  <td className={td}>{s.route}</td>
                  <td className={td}>{s.salesOfficer ? <A href={`/employees/staff/${s.salesOfficerUid}`}>{s.salesOfficer}</A> : null}</td>
                  <td className={tdNum}>{s.orders90 || ""}</td>
                  <td className={tdNum}>{s.value90 ? rs(s.value90) : ""}</td>
                  <td className={`${td} text-foreground/70`}>{s.lastOrder ? ago(s.lastOrder) : ""}</td>
                </tr>
              ))}
            </Table>
          </Card>
          {c.months.length ? (
            <Card title="Month by month, store by store" note="Order value, last 6 months">
              <Table head={["Store", ...c.months.map((m) => new Date(`${m.month}-01T00:00:00+05:30`).toLocaleDateString("en-IN", { month: "short", year: "2-digit" }))]} right={c.months.map((_, i) => i + 1)}>
                {active.map((s) => (
                  <tr key={s.uid}>
                    <td className={td}>{s.name}</td>
                    {c.months.map((m) => <td key={m.month} className={tdNum}>{m.byStore[s.uid] ? rsShort(m.byStore[s.uid]) : ""}</td>)}
                  </tr>
                ))}
                <tr className="font-medium">
                  <td className={td}>All stores</td>
                  {c.months.map((m) => <td key={m.month} className={tdNum}>{rsShort(m.total)}</td>)}
                </tr>
              </Table>
            </Card>
          ) : null}
          <Card title="Where the stores are" note={`${pins.length} of ${active.length} stores have a map pin`}>
            <div className="overflow-hidden rounded-lg border border-border"><TeamMap pins={pins} places /></div>
          </Card>
        </>
      ) : null}

      {tab === "orders" ? (
        <Card title="Orders, every store" note="Newest first; each order is one store's own, and is billed to that store">
          {c.orders.length ? (
            <Table head={["Order", "Placed", "Store", "Placed by", "Items", "Value", "Status"]} right={[4, 5]}>
              {c.orders.map((o) => (
                <tr key={o.uid}>
                  <td className={td}><A href={`/app-orders/${o.retail ? "retailers" : "distributors"}/${o.uid}`} className="font-mono text-[12px]">{o.orderId ?? o.uid.slice(0, 8)}</A></td>
                  <td className={`${td} whitespace-nowrap text-foreground/70`}>{when(o.at)}</td>
                  <td className={td}><A href={`/customers/firm/${o.storeUid}`}>{storeName.get(o.storeUid) ?? o.store}</A></td>
                  <td className={`${td} text-foreground/70`}>{placedVia({ appKind: o.appKind, bookedBy: o.bookedBy, notes: o.notes })}</td>
                  <td className={tdNum}>{o.items}</td>
                  <td className={tdNum}>{rs(o.value)}</td>
                  <td className={`${td} text-foreground/70`}>{o.status}</td>
                </tr>
              ))}
            </Table>
          ) : <Empty>No orders from any store yet.</Empty>}
        </Card>
      ) : null}

      {tab === "sales" ? (
        <Card title="Sales" note={`${from} to ${to} · every store's orders`}>
          <form action={base} className="mb-3 flex flex-wrap items-center gap-1.5 text-[13px]">
            <input type="hidden" name="tab" value="sales" />
            <input type="hidden" name="by" value={by} />
            <input type="date" name="from" defaultValue={from} className="h-8 rounded-md border border-border bg-background px-2" />
            <span className="text-foreground/60">to</span>
            <input type="date" name="to" defaultValue={to} className="h-8 rounded-md border border-border bg-background px-2" />
            <button className="h-8 rounded-md border border-border px-2.5 hover:bg-muted">Show</button>
            {sp.product || sp.category ? <Link href={salesHref({ product: null, category: null })} className="text-foreground/60 hover:underline">Clear filters</Link> : null}
          </form>
          <SalesCut
            filter={{ from, to, kind: "all", stores: c.stores.map((s) => s.uid), product: sp.product ?? null, category: sp.category ?? null }}
            group={by} href={salesHref} groups={SALES_CUTS} labels={{ retailer: "Store" }}
            drill={{ category: { key: "category", next: "product" }, product: { key: "product", next: "retailer" } }} />
        </Card>
      ) : null}
    </>
  );

  const side = (
    <section className="space-y-3 text-[13px]">
      <h2 className="text-[12px] font-medium tracking-wide text-tertiary-foreground uppercase">Billing</h2>
      <div><div className="text-tertiary-foreground">Tally ledger</div><A href={`/customers/firm/${firstWithLedger.uid}?tab=ledger`}>{c.ledger}</A></div>
      <div><div className="text-tertiary-foreground">Bills</div><div className="text-foreground">One bill per store, every bill to this ledger</div></div>
      <div><div className="text-tertiary-foreground">Price list</div><div className="text-foreground">{[...new Set(c.stores.map((s) => s.priceList ?? "Standard prices"))].join(", ")}</div></div>
      <div><div className="text-tertiary-foreground">Channel</div><div className="text-foreground">{[...new Set(c.stores.map((s) => s.channel).filter(Boolean))].join(", ")}</div></div>
      <p className="pt-2 text-[12px] text-foreground/60">A chain is every customer billed to the same Tally ledger. To add a store, set this ledger on it in the Customer Master.</p>
    </section>
  );

  return (
    <div className="flex flex-1 flex-col bg-background px-4 py-6 md:px-10 md:py-8">
      <div className="mx-auto w-full max-w-[1280px] space-y-8">
        <Header
          back={{ href: "/customers/chains", label: "Customer Master · Chains" }}
          name={c.ledger}
          tags={<><Tag strong>Chain</Tag><Tag>{c.totals.active} stores</Tag></>}
          line={[`${c.totals.stores - c.totals.active ? `${c.totals.stores - c.totals.active} inactive · ` : ""}billed together`]}
        />
        <Stats items={[
          { label: "Stores", value: String(c.totals.active), note: c.totals.stores > c.totals.active ? `${c.totals.stores - c.totals.active} inactive` : "all active" },
          { label: "Ordered, all time", value: rsShort(c.totals.value), note: `${c.totals.orders.toLocaleString("en-IN")} orders` },
          { label: "Last 90 days", value: rsShort(c.totals.value90), note: `${c.totals.orders90} orders` },
          { label: "Last order", value: c.totals.lastOrder ? (ago(c.totals.lastOrder) ?? "") : "None", note: day(c.totals.lastOrder) ?? undefined },
          { label: "Busiest store, 90 days", value: busiest?.value90 ? rsShort(busiest.value90) : "", note: busiest?.value90 ? busiest.name : undefined },
        ]} />
        <div className="grid items-start gap-x-14 gap-y-10 xl:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0 space-y-10">{main}</div>
          <aside className="min-w-0 space-y-8 xl:border-l xl:border-border xl:pl-8">{side}</aside>
        </div>
      </div>
    </div>
  );
}
