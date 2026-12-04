import { Fragment } from "react";
import Link from "next/link";
import { Route } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/cn/ui";
import { Stat } from "@/app/app-orders/parts";
import { cookies } from "next/headers";
import { dayLines, filterLines, listRoutes, readDateBy, validDate, type DayLine } from "@/lib/route-orders/data";
import { userFromToken } from "@/lib/access-server";
import { atLeast, levelFor } from "@/lib/access";
import { AutoRefresh, CancelProductButton, ConfirmButton, QtyCell, type CancelProduct } from "./sheet";
import { HandoverBar } from "./handover-bar";
import { dayHandover } from "@/lib/route-orders/handover";
import { CategorySummary } from "./category-summary";
import { Chip, DayFilters, Notice, inr, kg } from "./parts";
import { Qty, type QtyUnits } from "./qty";
import { labelOf, productLabels, type ProductLabel } from "@/lib/products/names";
import { ProductThumb } from "@/components/products/Product";

interface Column { sku: string; label: ProductLabel; name: string; category: string; pack: number; units: QtyUnits; sort: number }

const skuKey = (l: DayLine) => (l.product ? `p${l.product.sku_no}` : `s${l.sku}`);

const short = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short" });

export type SheetParams = { date?: string; buyer?: string; route?: string; confirmed?: string; by?: string };

/**
 * The route sheet, in two views. MIS ("mis", /route-orders): every order of the day, editable, with the Send to
 * Logistics button. Logistics ("logistics", /route-orders/fixed): only the orders MIS has sent, read-only.
 */
export async function RouteSheet({ sp, mode }: { sp: SheetParams; mode: "mis" | "logistics" }) {
  const fixed = mode === "logistics";
  const base = fixed ? "/route-orders/fixed" : "/route-orders";
  const date = validDate(sp.date);
  // what is sent is a delivery day
  const by = fixed ? "delivery" : readDateBy(sp.by);
  const me = await userFromToken((await cookies()).get("session")?.value);
  const canEdit = !fixed && !!me && (atLeast(levelFor(me, "routeorders"), "edit") || atLeast(levelFor(me, "apporders"), "edit"));
  const canSend = !fixed && !!me && atLeast(levelFor(me, "routeorders"), "edit");
  const buyer = sp.buyer || "all";
  const confirmed = sp.confirmed === "1";
  const route = sp.route || "all";
  const [day, routes, labels, handover] = await Promise.all([dayLines(date, by), listRoutes(), productLabels(), dayHandover(date)]);
  // Logistics sees only what MIS has sent
  const all = fixed ? day.filter((l) => l.sent) : day;
  const forBuyer = filterLines(all, { buyer, confirmed });
  const lines = filterLines(forBuyer, { route });

  const parties = (ls: DayLine[]) => new Set(ls.map((l) => l.party?.id ?? l.firmUid)).size;
  const routeHref = (r: string) => {
    const p = new URLSearchParams({ date });
    if (buyer !== "all") p.set("buyer", buyer);
    if (confirmed) p.set("confirmed", "1");
    if (by === "order") p.set("by", "order");
    if (r !== "all") p.set("route", r);
    return `${base}?${p}`;
  };

  const columns = new Map<string, Column>();
  for (const l of lines) {
    columns.set(skuKey(l), {
      sku: skuKey(l),
      label: labelOf(labels, l.sku, l.product?.name ?? l.skuName),
      name: labelOf(labels, l.sku, l.product?.name ?? l.skuName).name,
      category: l.product?.category ?? "Not in master",
      pack: Number(l.product?.pack_size ?? 1),
      units: { pack: Number(l.product?.pack_size ?? 1), unit: l.packUnit, base: l.baseUnit },
      sort: l.product?.sort ?? 9999,
    });
  }
  const cols = [...columns.values()].sort((a, b) => a.sort - b.sort);
  const categories: Array<{ name: string; span: number }> = [];
  for (const c of cols) {
    const last = categories[categories.length - 1];
    if (last?.name === c.category) last.span++;
    else categories.push({ name: c.category, span: 1 });
  }

  const weight = (l: DayLine) => l.qty * Number(l.product?.weight_kg ?? 0);
  const rows = new Map<string, { key: string; name: string; route: string; routeSort: number; channel: string | null; pending: boolean; matched: boolean; qty: Map<string, number>; kg: number; value: number;
    orders: Map<string, { id: number; retail: boolean; status: string; orderDate: string; deliveryDate: string; locked: string | null; sent: boolean }>;
    /** which orders each product is on */
    skuOrders: Map<string, Set<string>> }>();
  const sortOf = new Map(routes.map((r) => [r.name, r.sort]));
  const totals = new Map<string, number>();
  for (const l of lines) {
    const key = l.party ? `p${l.party.id}` : `f${l.firmUid}`;
    let r = rows.get(key);
    if (!r) {
      const rt = l.routeName ?? "No route";
      r = { key, name: l.party?.name ?? l.firmName, route: rt, routeSort: sortOf.get(rt) ?? 999, channel: l.party?.channel ?? null, pending: false, matched: !!l.party, qty: new Map(), kg: 0, value: 0, orders: new Map(), skuOrders: new Map() };
      rows.set(key, r);
    }
    r.orders.set(l.orderUid, {
      id: l.orderId, retail: l.retail, status: l.status, orderDate: l.orderDate, deliveryDate: l.deliveryDate, sent: l.sent,
      locked: l.sent ? "Sent to Logistics: fixed, it can no longer be changed" : l.voucherNo ? `Billed (${l.voucherNo}): cancel the bill to change it` : l.onTrip ? "On a trip: take it off the trip on the Dispatch page to change it" : null,
    });
    r.skuOrders.set(skuKey(l), (r.skuOrders.get(skuKey(l)) ?? new Set()).add(l.orderUid));
    r.qty.set(skuKey(l), (r.qty.get(skuKey(l)) ?? 0) + l.qty);
    totals.set(skuKey(l), (totals.get(skuKey(l)) ?? 0) + l.qty);
    r.kg += weight(l);
    r.value += l.amount;
    if (l.status.toLowerCase() !== "confirmed") r.pending = true;
  }
  const table = [...rows.values()].sort((a, b) => a.routeSort - b.routeSort || a.name.localeCompare(b.name));
  const groups = [...new Set(table.map((r) => r.route))];
  const totalKg = lines.reduce((s, l) => s + weight(l), 0);
  const totalValue = lines.reduce((s, l) => s + l.amount, 0);
  const unmatched = table.filter((r) => !r.matched).length;
  const unknownSkus = new Set(lines.filter((l) => !l.product).map((l) => l.sku)).size;
  // the pending orders the office can still confirm
  const pendingUids = [...new Set(lines.filter((l) => l.status.toLowerCase() === "pending" && !l.voucherNo && !l.sent).map((l) => l.orderUid))];
  // the real SKU behind a column (a product-master column may be keyed by its number)
  const skuOf = new Map(lines.map((l) => [skuKey(l), l.sku]));
  // the "Cancel a product" review: each product on the sheet with the orders it is on
  const linesPerOrder = new Map<string, number>();
  for (const l of lines) linesPerOrder.set(l.orderUid, (linesPerOrder.get(l.orderUid) ?? 0) + 1);
  const cancelable: CancelProduct[] = cols.map((c) => {
    const byOrder = new Map<string, CancelProduct["orders"][number]>();
    for (const l of lines.filter((x) => skuKey(x) === c.sku)) {
      const o = byOrder.get(l.orderUid) ?? {
        uid: l.orderUid, orderId: l.orderId, customer: l.party?.name ?? l.firmName, route: l.routeName ?? "No route", qty: 0,
        confirmed: l.status.toLowerCase() === "confirmed", only: (linesPerOrder.get(l.orderUid) ?? 0) === 1,
        locked: l.sent ? "Sent to Logistics" : l.voucherNo ? "Billed" : l.onTrip ? "On a trip" : null,
      };
      o.qty += l.qty;
      byOrder.set(l.orderUid, o);
    }
    return { sku: skuOf.get(c.sku) ?? c.sku, name: c.name, image: c.label.image ?? null, pack: c.pack, unit: c.units.unit, base: c.units.base, orders: [...byOrder.values()].sort((a, b) => a.route.localeCompare(b.route) || a.customer.localeCompare(b.customer)) };
  });

  return (
    <div className="flex flex-1 flex-col bg-background p-4 md:p-6">
      <div className="w-full space-y-4">
        <PageHeader
          icon={Route}
          title={fixed ? "Fixed orders" : "Route sheet"}
          subtitle={fixed
            ? "The orders MIS has sent to Logistics for this delivery day, route by route. They are fixed: nobody can change or cancel them."
            : canEdit
            ? "The day's orders route by route, unconfirmed ones tinted. Click a quantity to change it; the order, the app and the invoice follow."
            : "The day's orders from the apps and portal, route by route; unconfirmed ones are tinted."}
          actions={<div className="flex flex-wrap items-center gap-2"><AutoRefresh />{canEdit ? <CancelProductButton products={cancelable} /> : null}{canEdit ? <ConfirmButton big uids={pendingUids} label={`Confirm all pending (${pendingUids.length})`} /> : null}</div>}
        />
        <HandoverBar date={date} day={handover} mode={mode} canSend={canSend} byOrderDate={by === "order"} />
        <DayFilters base={base} fixed={fixed} date={date} buyer={buyer} route={route === "all" ? undefined : route} confirmed={confirmed} by={by} />

        <div className="flex flex-wrap gap-1.5 border-t border-border pt-3">
          <Chip href={routeHref("all")} on={route === "all"}>All routes <span className="ml-1 opacity-70">{parties(forBuyer)}</span></Chip>
          {routes.map((r) => {
            const n = parties(filterLines(forBuyer, { route: String(r.id) }));
            return <Chip key={r.id} href={routeHref(String(r.id))} on={route === String(r.id)}>{r.name} <span className="ml-1 opacity-70">{n}</span></Chip>;
          })}
          {forBuyer.some((l) => !l.party?.route_id) ? <Chip href={routeHref("none")} on={route === "none"}>No route <span className="ml-1 opacity-70">{parties(filterLines(forBuyer, { route: "none" }))}</span></Chip> : null}
        </div>

        <div className="grid grid-cols-2 gap-4 rounded-lg border border-border p-4 md:grid-cols-4">
          <Stat label="Customers" value={table.length} />
          <Stat label="Orders" value={new Set(lines.map((l) => l.orderUid)).size} />
          <Stat label="Load" value={kg(totalKg)} />
          <Stat label="Value" value={inr(totalValue)} />
        </div>

        <CategorySummary lines={lines} />

        {unmatched || unknownSkus ? (
          <Notice tone="warn">
            {unmatched ? `${unmatched} customer${unmatched === 1 ? " isn't" : "s aren't"} matched to the customer master. ` : ""}
            {unknownSkus ? `${unknownSkus} product${unknownSkus === 1 ? " isn't" : "s aren't"} in the product master. ` : ""}
            <Link href="/route-orders/masters" className="font-medium underline">Fix them</Link> to get them on the right route and billed.
          </Notice>
        ) : null}

        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full border-collapse text-sm">
            <thead className="bg-muted text-xs text-muted-foreground">
              <tr>
                <th rowSpan={2} className="sticky left-0 z-20 min-w-56 bg-muted px-3 py-2 text-left font-semibold">Customer</th>
                {categories.map((c, i) => <th key={i} colSpan={c.span} className="whitespace-nowrap border-l border-border px-2 py-1.5 text-center font-semibold">{c.name}</th>)}
                <th rowSpan={2} className="border-l border-border px-3 py-2 text-right font-semibold">Load</th>
                <th rowSpan={2} className="px-3 py-2 text-right font-semibold">Value</th>
              </tr>
              <tr>
                {cols.map((c) => (
                  <th key={c.sku} className="min-w-20 border-l border-t border-border px-2 py-1.5 text-right align-bottom font-medium">
                    <div className="flex justify-end"><ProductThumb image={c.label.image} size={28} /></div>
                    <div className="font-mono text-[10px] font-normal text-tertiary-foreground">{c.label.sku}</div>
                    {c.name.replace(/^Gaia /, "")}
                    <div className="font-normal text-muted-foreground">{[c.label.qty, c.label.unit].filter(Boolean).join(" ") || "—"}</div>
                    <div className="font-normal text-tertiary-foreground">{c.pack > 1 ? `1 ${c.units.unit || "CASE"} = ${c.pack} ${c.units.base}` : c.units.base}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g}>
                  {route === "all" ? <tr className="border-t border-border bg-muted/40"><td colSpan={cols.length + 3} className="sticky left-0 px-3 py-1.5 text-xs font-semibold">{g}</td></tr> : null}
                  {table.filter((r) => r.route === g).map((r) => (
                    <tr key={r.key} className={`border-t border-border ${r.pending ? "bg-secondary hover:bg-muted" : "hover:bg-muted/40"}`}>
                      <td className={`sticky left-0 z-10 px-3 py-2 ${r.pending ? "bg-secondary shadow-[inset_3px_0_0_var(--primary)]" : "bg-background"}`}>
                        {/* the customer's name opens its order (the first, when it has several); each order number opens that order */}
                        {(() => {
                          const href = (uid: string, o: { retail: boolean }) => `/app-orders/${o.retail ? "retailers" : "distributors"}/${uid}`;
                          const list = [...r.orders.entries()];
                          return (
                            <>
                              <Link href={href(list[0][0], list[0][1])} className="font-medium hover:text-primary hover:underline">{r.name}</Link>
                              <div className="mt-0.5 space-y-0.5 text-xs">
                                {list.map(([uid, o]) => (
                                  <div key={uid} className="flex flex-wrap items-center gap-x-1.5">
                                    <Link href={href(uid, o)} className="font-mono text-primary hover:underline" title={`Open order #${o.id} (${o.status})`}>#{o.id}</Link>
                                    <span className="text-[11px] text-muted-foreground">ordered {short(o.orderDate)} · for {short(o.deliveryDate)}</span>
                                  </div>
                                ))}
                              </div>
                            </>
                          );
                        })()}
                        <div className="mt-0.5 flex flex-wrap gap-1">
                          {r.channel ? <Pill dot={false}>{r.channel}</Pill> : null}
                          {r.pending ? <Pill>Pending</Pill> : null}
                          {!fixed && [...r.orders.values()].every((o) => o.sent) ? <Pill dot={false}>Sent to Logistics</Pill> : null}
                          {r.pending && canEdit ? <ConfirmButton uids={[...r.orders].filter(([, o]) => o.status.toLowerCase() === "pending" && !o.locked).map(([u]) => u)} /> : null}
                          {!r.matched ? <Pill tone="danger">Not matched</Pill> : null}
                        </div>
                      </td>
                      {cols.map((c) => {
                        const q = r.qty.get(c.sku) ?? 0;
                        if (!canEdit) return <td key={c.sku} className="num whitespace-nowrap border-l border-border px-3 py-2.5 text-right">{q ? <Qty pieces={q} units={c.units} /> : ""}</td>;
                        // a product already on this customer's order(s); an empty cell adds it to its only order
                        const on = [...(r.skuOrders.get(c.sku) ?? [])];
                        const target = on.length ? on : r.orders.size === 1 ? [...r.orders.keys()] : [];
                        const locked = target.length !== 1
                          ? (target.length ? "On more than one order: open the order to change it" : "Several orders: open the order to add it")
                          : r.orders.get(target[0])?.locked ?? null;
                        return (
                          <td key={c.sku} className="whitespace-nowrap border-l border-border px-1 py-1.5 text-right">
                            <QtyCell uids={target} sku={skuOf.get(c.sku) ?? c.sku} name={c.name} customer={r.name} qty={q} pack={c.pack} unit={c.units.unit} base={c.units.base} locked={locked} />
                          </td>
                        );
                      })}
                      <td className="num whitespace-nowrap border-l border-border px-3 py-2 text-right text-muted-foreground">{kg(r.kg)}</td>
                      <td className="num whitespace-nowrap px-3 py-2 text-right font-medium">{inr(r.value)}</td>
                    </tr>
                  ))}
                </Fragment>
              ))}
              {table.length === 0 ? <tr><td colSpan={cols.length + 3} className="px-3 py-10 text-center text-muted-foreground">{fixed && !handover.lots.length ? "MIS has not sent this day's orders yet." : "No orders for this date and filter."}</td></tr> : null}
            </tbody>
            {table.length ? (
              <tfoot className="border-t-2 border-border bg-muted/40 font-semibold">
                <tr>
                  <td className="sticky left-0 z-10 bg-muted px-3 py-2 align-bottom">Total</td>
                  {/* the product again at the bottom, as in the header: photo, name, size, and its total */}
                  {cols.map((c) => (
                    <td key={c.sku} className="min-w-20 border-l border-border px-2 py-2.5 text-right align-top">
                      <div className="flex justify-end"><ProductThumb image={c.label.image} size={28} /></div>
                      <div className="mt-1 text-xs font-medium text-muted-foreground">{c.name.replace(/^Gaia /, "")}</div>
                      <div className="text-[11px] font-normal text-tertiary-foreground">{[c.label.qty, c.label.unit].filter(Boolean).join(" ") || "—"}</div>
                      <div className="mt-1.5 text-sm font-semibold"><Qty pieces={totals.get(c.sku) ?? 0} units={c.units} /></div>
                    </td>
                  ))}
                  <td className="num whitespace-nowrap border-l border-border px-3 py-2 text-right align-bottom">{kg(totalKg)}</td>
                  <td className="num whitespace-nowrap px-3 py-2 text-right align-bottom">{inr(totalValue)}</td>
                </tr>
              </tfoot>
            ) : null}
          </table>
        </div>
      </div>
    </div>
  );
}
