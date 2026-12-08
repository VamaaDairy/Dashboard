import { LocationMap } from "@/components/profile/LocationMap";
import { ProductThumb } from "@/components/products/Product";
import { PhotoStrip } from "@/components/photos/PhotoStrip";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cookies } from "next/headers";
import { buttonVariants } from "@/components/ui/button";
import {
  A, Account, Breakdown, Card, Chain, Details, Empty, Facts, Header, Layout, MonthBars, Stats, Table, Tabs, Tag,
  ago, day, rs, rsShort, td, tdNum, when,
} from "@/components/profile/parts";
import { userFromToken } from "@/lib/access-server";
import { CUSTOMER_KINDS, firmOrders, firmProfile, servedFirms } from "@/lib/customers";
import { chainOf } from "@/lib/customers/chains";
import { firmExtras, firmMore, type FirmExtras, type TimelineItem } from "@/lib/profiles";
import { LEDGER_MONTHS, distLedger, type DistLedger } from "@/lib/distributor/ledger";
import { combineLedgers, ledgerFamily, securityDeposit } from "@/lib/tally/ledger-family";
import type { TallyVoucher, VoucherParty } from "@/lib/tally/vouchers";
import { cn } from "@/lib/utils";
import { VoucherSheet } from "@/components/profile/VoucherSheet";
import { BILL_FILTERS, BillWisePayments, type BillFilter } from "@/components/profile/BillWise";
import { hasBillWise, loadBillWise } from "@/lib/tally/bill-wise";
import { loadStatement, takesStatement } from "@/lib/tally/party-statement";
import { uploadStatementAction } from "./statement-actions";

export const dynamic = "force-dynamic";

const LOGIN: Record<string, string> = { distributor: "Distributor app", retailer: "Retailer app", salesman: "Sales officer" };
const TABS = ["overview", "ledger", "bills", "sales", "prices", "network", "accounts", "activity"] as const;
const SOURCE: Record<string, string> = { retailer: "Retailer price", distributor: "Distributor price", product: "Base DP, no price set" };
type Tab = (typeof TABS)[number];

/**
 * One customer (super stockist, distributor, MFS, institution, parlour or retailer), laid out like a detail page:
 * header and key numbers, then activity in tabs (overview, orders and money, network, accounts and records,
 * history) beside a column with their contact, business and sales details.
 */
export default async function FirmProfilePage({ params, searchParams }: { params: Promise<{ uid: string }>; searchParams: Promise<{ tab?: string; months?: string; v?: string; bw?: string; from?: string; to?: string; q?: string; b?: string; full?: string; stmt?: string }> }) {
  const { uid } = await params;
  const sp = await searchParams;
  const f = await firmProfile(uid);
  if (!f) notFound();
  // bill-wise payments: only for the parties whose payments are followed bill by bill (RRL, D-Mart, SKM)
  const billWise = hasBillWise(f.tallyName);
  const tab: Tab = (TABS as readonly string[]).includes(sp.tab ?? "") && (sp.tab !== "bills" || billWise) ? (sp.tab as Tab) : "overview";
  const me = await userFromToken((await cookies()).get("session")?.value);
  const [orders, served, x] = await Promise.all([
    firmOrders(uid),
    f.kind !== "retailers" ? servedFirms(uid) : Promise.resolve([]),
    firmExtras(uid, { name: f.name, phone: f.phone, tallyLedger: f.tallyName }),
  ]);
  // their account in Tally, read only when the Ledger tab is open
  const months = (LEDGER_MONTHS as readonly number[]).includes(Number(sp.months)) ? Number(sp.months) : 3;
  // the same party's other ledgers in Tally (a new one each year, Fresh / Ghee apart): all of them make its account
  const family = f.tallyName ? await ledgerFamily(f.tallyName) : [];
  const bills = tab === "bills" && f.tallyName ? await loadBillWise([f.tallyName, ...family.map((l) => l.name)]) : null;
  // Reliance's own statement of our account, beside each bill
  const statement = tab === "bills" ? await loadStatement(f.tallyName) : null;
  const own = tab === "ledger" && f.tallyName ? await distLedger(f.tallyName, months) : null;
  // the Ledger tab: every ledger's entries together, in date order, one running balance
  const ledger = tab === "ledger" && f.tallyName && family.length
    ? combineLedgers([{ name: f.tallyName, ledger: own }, ...(await Promise.all(family.map(async (l) => ({ name: l.name, ledger: await distLedger(l.name, months) }))))])
    : own;
  // their security deposit in Tally (its own SD ledger): shown as a number of its own, never in the outstanding
  const deposit = await securityDeposit([f.tallyName, ...family.map((l) => l.name), f.name].filter((n): n is string => !!n));
  const more = await firmMore(uid, f.name);
  // one store of a chain (several stores billed to one Tally ledger)
  const storeChain = await chainOf(uid);
  const kind = CUSTOMER_KINDS.find((k) => k.key === f.kind);
  const map = f.lat && f.lng ? `https://www.google.com/maps/search/?api=1&query=${f.lat},${f.lng}` : null;
  const orderHref = (o: { uid: string }) => `/app-orders/${f.kind === "retailers" ? "retailers" : "distributors"}/${o.uid}`;
  const base = `/customers/firm/${f.uid}`;
  const serves = f.kind !== "retailers";
  const records = f.logins.length + (f.routeParty ? 1 : 0) + x.sameMobile.d2c.length + x.sameMobile.whatsapp.length + x.sameMobile.firms.length + x.creditNotes.length + x.complaints.length;
  // what they owe across all their Tally ledgers (the current one and the earlier years / Fresh / Ghee); never the deposit
  const tallyOwes = x.tally?.balance != null ? Math.round((x.tally.balance + family.reduce((t, l) => t + l.closing, 0)) * 100) / 100 : null;
  const owes = tallyOwes ?? (x.ledger.entries.length ? x.ledger.balance : null);
  const chain = x.chain.map((c) => ({ href: `/customers/firm/${c.uid}`, name: c.name, sub: c.kind }));

  const ordersTable = (list: typeof orders) => list.length ? (
    <Table head={["Order", "Placed", "Via", "Items", "Qty", "Value", "Status"]} right={[3, 4, 5]}>
      {list.map((o) => (
        <tr key={o.uid}>
          <td className={td}><A href={orderHref(o)} className="font-mono text-[12px]">{o.orderId ?? o.uid.slice(0, 8)}</A></td>
          <td className={`${td} whitespace-nowrap text-foreground/70`}>{when(o.at)}</td>
          <td className={`${td} text-foreground/70`}>{o.appKind ? LOGIN[o.appKind] ?? o.appKind : "Portal"}</td>
          <td className={tdNum}>{o.items}</td>
          <td className={tdNum}>{o.qty}</td>
          <td className={tdNum}>{rs(o.total)}</td>
          <td className={`${td} text-foreground/70`}>{o.status}</td>
        </tr>
      ))}
    </Table>
  ) : <Empty>No orders yet.</Empty>;

  const main = (
    <>
      <Tabs base={base} on={tab} tabs={[
        { key: "overview", label: "Overview" },
        { key: "ledger", label: "Ledger (Tally)" },
        ...(billWise ? [{ key: "bills", label: "Bill-wise payments" }] : []),
        { key: "sales", label: "Orders & money", count: x.stats.orders },
        { key: "prices", label: "Prices", count: more.prices.length },
        { key: "network", label: serves ? "Network" : "Served by", count: serves ? x.network.total : undefined },
        { key: "accounts", label: "Accounts & records", count: records },
        { key: "activity", label: "Activity", count: more.timeline.length },
      ]} />

      {tab === "overview" ? (
        <>
          <Card title="Orders" note={`Last 12 months · ${rs(x.stats.value)} across ${x.stats.orders} orders in all`}><MonthBars months={x.monthly} /></Card>
          <div className="grid gap-x-12 gap-y-10 lg:grid-cols-2">
            <Card title="Top products" note="By order value, all time"><Products rows={x.products} /></Card>
            <Card title="Served by"><Chain above={chain} self={{ name: f.name, sub: kind?.one ?? f.channel }} empty="Buys directly from Gaia." /></Card>
          </div>
          <Card title="Latest orders">{ordersTable(orders.slice(0, 5))}</Card>
          {/* the outlet's own photos from the Gaia Distributors app (optional; nothing shows without any) */}
          <PhotoStrip kind="outlet" refId={f.uid} label="Outlet photos (from the app)" />
        </>
      ) : null}

      {tab === "ledger" ? <TallyLedger name={f.tallyName} ledger={ledger} months={months} base={`${base}?tab=ledger`} open={Number(sp.v) || null}
        title={family.length ? `Ledger (Tally) · all ${family.length + 1} ledgers together` : undefined} /> : null}

      {tab === "bills" && bills ? (
        <BillWisePayments data={bills} base={base}
          filter={BILL_FILTERS.some((x) => x.key === sp.bw) ? (sp.bw as BillFilter) : "all"}
          from={sp.from === "all" || /^\d{4}-\d{2}-\d{2}$/.test(sp.from ?? "") ? sp.from! : null}
          to={/^\d{4}-\d{2}-\d{2}$/.test(sp.to ?? "") ? sp.to! : null}
          find={sp.q ?? ""} open={sp.b ?? null} full={sp.full === "1"} title={`${f.name} · Bill-wise payments`}
          statement={statement}
          upload={takesStatement(f.tallyName) ? (
            <form action={uploadStatementAction} className="flex flex-wrap items-center gap-3 py-3 text-[13px]">
              <input type="hidden" name="uid" value={f.uid} />
              <span className="font-medium text-foreground">Reliance statement of account</span>
              <span className="text-tertiary-foreground">
                {statement ? `${statement.fileName}, uploaded ${new Date(statement.uploadedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} by ${statement.uploadedBy}` : "Not uploaded yet"}
              </span>
              <input type="file" name="file" accept=".xlsx" required className="text-[13px]" />
              <button type="submit" className="h-8 rounded-md border border-border px-3 text-[13px] text-foreground hover:bg-muted">{statement ? "Upload a newer one" : "Upload"}</button>
              {sp.stmt ? <span className="font-medium text-foreground">{sp.stmt}</span> : null}
            </form>
          ) : null} />
      ) : null}

      {tab === "sales" ? (
        <>
          <Card title="Orders by month" note="Last 12 months"><MonthBars months={x.monthly} /></Card>
          <div className="grid gap-x-12 gap-y-10 lg:grid-cols-2">
            <Card title="Summary">
              <Facts rows={[
                ["Orders placed", `${x.stats.orders.toLocaleString("en-IN")} · ${rs(x.stats.value)}`],
                ["Last 90 days", `${x.stats.orders90} · ${rs(x.stats.value90)}`],
                ["Average order", x.stats.orders ? rs(x.stats.value / x.stats.orders) : null],
                ["First order", day(x.stats.first)],
                ["Last order", x.stats.last ? `${day(x.stats.last)} (${ago(x.stats.last)})` : null],
                ["Orders received", serves && x.received.orders ? `${x.received.orders.toLocaleString("en-IN")} · ${rs(x.received.value)}` : null],
                ["Invoices", x.invoices || null],
              ]} />
            </Card>
            <Card title="Money" note={x.tally ? `Tally ledger: ${x.tally.ledger}` : undefined}>
              <Facts rows={[
                ["Outstanding (Tally)", x.tally ? (x.tally.balance !== null ? rs(x.tally.balance) : x.tally.error) : "No Tally ledger linked"],
                ["App ledger balance", x.ledger.entries.length ? rs(x.ledger.balance) : null],
                ["Credit limit", f.creditLimit ? rs(f.creditLimit) : null],
                ["Price list", f.priceList ?? "Standard prices"],
              ]} />
            </Card>
          </div>
          <Card title="Ordering pattern">
            <div className="grid gap-x-12 gap-y-6 lg:grid-cols-3">
              <Facts rows={[
                ["Orders a month", more.pattern.perMonth !== null ? more.pattern.perMonth.toFixed(1) : null],
                ["Days between orders", more.pattern.avgGapDays !== null ? `${Math.round(more.pattern.avgGapDays)} on average` : null],
                ["Usually orders on", more.pattern.topWeekday],
                ["Since last order", more.pattern.daysSinceLast !== null ? `${more.pattern.daysSinceLast} days` : null],
              ]} />
              <div><div className="mb-1 text-[12px] text-tertiary-foreground">How they order</div>{more.pattern.via.length ? <Breakdown rows={more.pattern.via} total={x.stats.orders} /> : <Empty>No orders yet.</Empty>}</div>
              <div><div className="mb-1 text-[12px] text-tertiary-foreground">Order status</div>{more.pattern.statuses.length ? <Breakdown rows={more.pattern.statuses} total={x.stats.orders} /> : <Empty>No orders yet.</Empty>}</div>
            </div>
          </Card>
          {x.ledger.entries.length ? (
            <Card title="Ledger" note="Latest entries in the app ledger">
              <Table head={["Date", "Entry", "Reference", "Debit", "Credit"]} right={[3, 4]}>
                {x.ledger.entries.map((l, i) => (
                  <tr key={i}>
                    <td className={`${td} whitespace-nowrap`}>{day(l.date)}</td>
                    <td className={`${td} capitalize`}>{l.kind}</td>
                    <td className={`${td} text-foreground/70`}>{l.ref ?? l.notes ?? "—"}</td>
                    <td className={tdNum}>{l.debit ? rs(l.debit) : ""}</td>
                    <td className={tdNum}>{l.credit ? rs(l.credit) : ""}</td>
                  </tr>
                ))}
              </Table>
            </Card>
          ) : null}
          <Card title="Top products" note="By order value, all time"><Products rows={x.products} /></Card>
          <Card title="Orders" note={orders.length >= 100 ? "Latest 100" : undefined}>{ordersTable(orders)}</Card>
        </>
      ) : null}

      {tab === "network" ? (
        <>
          <Card title="Served by" note="From Gaia down to this customer"><Chain above={chain} self={{ name: f.name, sub: kind?.one ?? f.channel }} empty="Buys directly from Gaia." /></Card>
          {serves ? (
            <>
              <Card title="Customers they serve" note={x.network.total > served.length ? `${served.length} directly · ${x.network.total.toLocaleString("en-IN")} at every level below` : `${served.length} directly`}>
                {served.length ? (
                  <ul className="grid gap-x-10 md:grid-cols-2">
                    {served.map((s) => (
                      <li key={s.uid} className="flex items-baseline justify-between gap-3 border-b border-border py-2.5 text-[13px]">
                        <A href={`/customers/firm/${s.uid}`} className="truncate">{s.name}</A>
                        <span className="shrink-0 text-[12px] text-tertiary-foreground">{[s.city, s.active ? null : "inactive"].filter(Boolean).join(" · ")}</span>
                      </li>
                    ))}
                  </ul>
                ) : <Empty>No customer is mapped to this one yet.</Empty>}
              </Card>
              {x.network.byKind.length ? <Card title="By channel"><Breakdown rows={x.network.byKind.map((k) => ({ label: k.kind, n: k.n }))} total={x.network.total} /></Card> : null}
            </>
          ) : null}
        </>
      ) : null}

      {tab === "accounts" ? (
        <>
          <Card title="Logins and accounts" note={f.phone ? `App logins, and anything else on ${f.phone}` : "App logins. No mobile on record, so other accounts can't be matched."}>
            {f.logins.length ? f.logins.map((l) => (
              <Account key={`${l.kind}${l.phone}`} title={LOGIN[l.kind] ?? l.kind} id={l.phone} status={l.active ? "On" : "Off"} meta="Gaia Distributors app" />
            )) : <Account title="Gaia Distributors app" id="No login yet" />}
            <Account title="Route orders party" id={f.routeParty ? f.routeParty.name : "Not linked"} meta={f.routeParty?.route ?? undefined} href={f.routeParty ? "/route-orders/masters" : undefined} />
            <Account title="Tally ledger" id={x.tally?.ledger ?? "Not linked"}
              status={x.tally?.balance != null ? (x.tally.balance > 0 ? `Owes ${rs(x.tally.balance)}` : "Settled") : undefined}
              meta={x.tally?.error ?? undefined} href={x.tally ? "/outstandings" : undefined} />
            {x.sameMobile.d2c.map((c) => (
              <Account key={c.id} title="Gaia app (D2C)" id={c.name} meta={`${c.orders} orders${c.since ? ` · since ${day(c.since)}` : ""}`} href={`/d2c/customers/${c.id}`} />
            ))}
            {x.sameMobile.whatsapp.map((w) => (
              <Account key={w.waId} title="WhatsApp shop" id={w.name ?? w.waId} meta={w.last ? `Last message ${when(w.last)}` : undefined} href="/whatsapp/chats" />
            ))}
            {x.sameMobile.firms.map((o) => (
              <Account key={o.uid} title={`Also a ${o.kind.toLowerCase()} (same mobile)`} id={o.name} meta={o.code ?? undefined} href={`/customers/firm/${o.uid}`} />
            ))}
          </Card>
          <Card title="Sales returns" note="Matched by name or mobile">
            {x.creditNotes.length ? (
              <Table head={["Challan", "Date", "Status"]}>
                {x.creditNotes.map((c) => (
                  <tr key={c.id}>
                    <td className={td}><A href={`/credit-note/${c.id}`} className="font-mono text-[12px]">{c.no ?? "—"}</A></td>
                    <td className={`${td} text-foreground/70`}>{day(c.date)}</td>
                    <td className={`${td} capitalize text-foreground/70`}>{c.status ?? "—"}</td>
                  </tr>
                ))}
              </Table>
            ) : <Empty>No sales returns.</Empty>}
          </Card>
          <Card title="Complaints" note="Matched by name or mobile">
            {x.complaints.length ? (
              <Table head={["Complaint", "Date", "Product", "Claim", "Stage"]} right={[3]}>
                {x.complaints.map((c) => (
                  <tr key={c.id}>
                    <td className={td}><A href={`/cn/${c.id}`} className="font-mono text-[12px]">{c.no ?? "—"}</A></td>
                    <td className={`${td} text-foreground/70`}>{day(c.date)}</td>
                    <td className={td}>{c.product ?? "—"}</td>
                    <td className={tdNum}>{c.value ? rs(c.value) : "—"}</td>
                    <td className={`${td} capitalize text-foreground/70`}>{c.stage ?? "—"}</td>
                  </tr>
                ))}
              </Table>
            ) : <Empty>No complaints.</Empty>}
          </Card>
        </>
      ) : null}

      {tab === "prices" ? (
        <Card title={`What the Gaia ${more.app === "retail" ? "Retail" : "Distributors"} app shows them`}
          note={`The ${more.app === "retail" ? "Retail" : "Distributor"} app's product list, at ${f.priceList ? `their price list ${f.priceList}` : `the ${more.app === "retail" ? "Retailer" : "Distributor"} price`} from the Prices page · the same prices their orders use`}
          action={<A href={`/price-list/customers?c=${f.uid}`} className="text-[13px]">Open in Prices →</A>}>
          {more.prices.length ? (
            <Table head={["Product", "SKU", "MRP", "Their price", "Below MRP", "From"]} right={[2, 3, 4]}>
              {more.prices.map((p) => (
                <tr key={p.sku}>
                  <td className={td}><span className="flex items-center gap-2.5"><ProductThumb image={p.image} size={36} /><span>{p.name}{p.size ? <span className="text-foreground/60"> · {p.size}</span> : null}</span></span></td>
                  <td className={`${td} font-mono text-[12px] text-foreground/70`}>{p.sku}</td>
                  <td className={tdNum}>{p.mrp ? rs(p.mrp) : ""}</td>
                  <td className={`${tdNum} font-medium`}>{p.price !== null ? `₹${p.price.toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : ""}</td>
                  <td className={`${tdNum} text-foreground/70`}>{p.mrp && p.price !== null ? `${Math.round(((p.mrp - p.price) / p.mrp) * 1000) / 10}%` : ""}</td>
                  <td className={`${td} text-foreground/70`}>
                    {p.source === null ? <span className="text-destructive">No price, hidden in their app</span>
                      : p.source === "list" && p.list ? p.list
                      : p.source === "product" ? <span className="text-destructive">{SOURCE.product}</span>
                      : SOURCE[p.source]}
                  </td>
                </tr>
              ))}
            </Table>
          ) : <Empty>Their app has no products on sale.</Empty>}
        </Card>
      ) : null}

      {tab === "activity" ? (
        <Card title="Activity" note="Orders, order updates, complaints, sales returns, their own changes in the app and edits to their record, newest first">
          <Timeline rows={f.kind === "retailers" ? more.timeline.map((t) => ({ ...t, href: t.href?.replace("/app-orders/distributors/", "/app-orders/retailers/") ?? null })) : more.timeline} />
        </Card>
      ) : null}
    </>
  );

  const side = (
    <>
    {f.lat && f.lng ? (
      <section>
        <h2 className="mb-3 text-[12px] font-medium tracking-wide text-tertiary-foreground uppercase">Location</h2>
        <div className="overflow-hidden rounded-lg border border-border"><LocationMap lat={Number(f.lat)} lng={Number(f.lng)} label={f.name} /></div>
        {map ? <a href={map} target="_blank" rel="noreferrer" className="mt-2 inline-block text-[13px] underline-offset-4 hover:underline">Open in Google Maps ↗</a> : null}
      </section>
    ) : null}
    <Details groups={[
      { title: "Contact", rows: [
        ["Contact person", f.contactPerson],
        ["Mobile", f.phone ? <a href={`tel:${f.phone}`} className="hover:underline">{f.phone}</a> : null],
        ["Landline", f.landline],
        ["Email", f.email ? <a href={`mailto:${f.email}`} className="hover:underline">{f.email}</a> : null],
        ["Address", [f.address, f.area, f.city, f.district, f.state, f.pincode].filter(Boolean).join(", ")],
      ] },
      { title: "Business", rows: [
        ["Type / class", [f.type, f.class].filter(Boolean).join(" / ")],
        ["GSTIN", f.gstin, true],
        ["PAN", f.pan, true],
        ["Licence no.", f.licenceNo, true],
        ["Credit limit", f.creditLimit ? rs(f.creditLimit) : null],
        ["ERP code", f.erpCode, true],
        ["Customer since", day(f.createdAt)],
      ] },
    ]} />
    </>
  );

  return (
    <div className="flex flex-1 flex-col bg-background px-4 py-6 md:px-10 md:py-8">
      <div className="mx-auto w-full max-w-[1280px] space-y-8">
        <Header
          back={{ href: `/customers/${f.kind ?? "distributors"}`, label: `Customer Master · ${kind?.label ?? "Customers"}` }}
          name={f.name}
          tags={<><Tag strong>{f.active ? "Active" : "Inactive"}</Tag>{kind ? <Tag>{kind.one}</Tag> : f.channel ? <Tag>{f.channel}</Tag> : null}{f.type ? <Tag>{f.type}</Tag> : null}</>}
          line={[f.code, [f.city, f.state].filter(Boolean).join(", "), f.contactPerson, f.phone]}
          actions={<>
            {me?.role === "owner" ? <Link href="/hierarchy?of=customers" className={buttonVariants({ variant: "outline" })}>Hierarchy</Link> : null}
            <Link href={`/customers/firm/${f.uid}/edit`} className={buttonVariants({ variant: "outline" })}>Edit</Link>
          </>}
        />
        {storeChain ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border px-4 py-3 text-[13px]">
            <span className="font-medium text-foreground">One of {storeChain.stores} stores of {storeChain.ledger}</span>
            <span className="text-foreground/70">Billed together: each store&apos;s bill goes to this ledger</span>
            <A href={`/customers/chain/${encodeURIComponent(storeChain.ledger)}`} className="ml-auto">See all stores →</A>
          </div>
        ) : null}
        <AtAGlance items={[
          ["Sales officer", f.salesOfficer ? <>{x.salesOfficerUid ? <A href={`/employees/staff/${x.salesOfficerUid}`}>{f.salesOfficer}</A> : f.salesOfficer}{f.salesOfficerPhone ? <span className="text-tertiary-foreground"> · {f.salesOfficerPhone}</span> : null}</> : null],
          ["Managed by", !f.servedBy || f.servedBy.company
            ? "Vamaa Dairy (direct)"
            : <><A href={`/customers/firm/${f.servedBy.uid}`}>{f.servedBy.name}</A>{f.servedBy.channel ? <span className="text-tertiary-foreground"> · {title(f.servedBy.channel)}</span> : null}</>],
          ["Beat", f.route],
          ["Delivery route", f.routeParty?.route ?? null],
          ["Channel", f.channel ? title(f.channel) : null],
          ["Price list", f.priceList ?? "Standard prices"],
          ["Tally ledger", f.tallyName ? <A href={`${base}?tab=ledger`}>{f.tallyName}</A> : null],
          ["Route orders party", f.routeParty?.name ?? null],
        ]} />
        <Stats items={[
          { label: "Ordered, all time", value: rsShort(x.stats.value), note: `${x.stats.orders.toLocaleString("en-IN")} orders` },
          { label: "Last 90 days", value: rsShort(x.stats.value90), note: `${x.stats.orders90} orders` },
          { label: "Last order", value: x.stats.last ? (ago(x.stats.last) ?? "—") : "None", note: day(x.stats.last) ?? undefined },
          serves
            ? { label: "Customers served", value: x.network.total.toLocaleString("en-IN"), note: `${x.network.direct} directly` }
            : { label: "Average order", value: x.stats.orders ? rs(x.stats.value / x.stats.orders) : "—" },
          { label: "Outstanding", value: owes === null ? "—" : rs(owes), note: x.tally ? (x.tally.error ? "Tally not reachable" : family.length ? `all ${family.length + 1} Tally ledgers` : "from Tally") : x.ledger.entries.length ? "app ledger" : "no ledger linked" },
          // kept apart from the outstanding: a deposit is not money owed
          ...(deposit ? [{
            label: "Security deposit", value: rs(deposit.amount),
            note: deposit.ledgers.every((l) => l.heldBy === "Gaia") ? "with Gaia · not in outstanding" : deposit.ledgers.every((l) => l.heldBy === "Party") ? "paid by Gaia · not in outstanding" : "not in outstanding",
          }] : []),
        ]} />
        <Layout main={main} side={side} />
      </div>
    </div>
  );
}

function Products({ rows }: { rows: FirmExtras["products"] }) {
  if (!rows.length) return <Empty>No products ordered yet.</Empty>;
  return (
    <Table head={["Product", "Qty", "Orders", "Value"]} right={[1, 2, 3]}>
      {rows.map((r) => (
        <tr key={`${r.sku}${r.name}`}>
          <td className={td}>{r.name}</td>
          <td className={tdNum}>{r.qty.toLocaleString("en-IN")}</td>
          <td className={tdNum}>{r.orders}</td>
          <td className={tdNum}>{rs(r.value)}</td>
        </tr>
      ))}
    </Table>
  );
}

const LEDGER_KIND: Record<string, string> = { sales: "Bill", sale: "Bill", rcpt: "Payment", jrnl: "Adjustment", receipt: "Payment", "sales return": "Sales return", "c/note": "Sales return", "debit note": "Debit note", "d/note": "Debit note", journal: "Adjustment" };
const count = (n: number) => `${n.toLocaleString("en-IN")} ${n === 1 ? "entry" : "entries"}`;
const owedText = (v: number) => (v < -0.005 ? `${rs(-v)} advance` : rs(v));
const readTime = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Their account as Tally keeps it: what is owed now, the period at a glance, and every bill, payment, sales return
 * and adjustment with the balance after it, newest first. Read from Tally (nothing written); the last copy shows when
 * Tally can't be reached.
 */
function TallyLedger({ name, ledger, months, base, open, title = "Ledger (Tally)" }: { name: string | null; ledger: DistLedger | null; months: number; base: string; open: number | null; title?: string }) {
  if (!name) return <Card title={title}><Empty>No Tally name is set for this customer, so its Tally ledger can&apos;t be read. Add it with Edit (Tally name).</Empty></Card>;
  const periods = (
    <div className="flex gap-4 text-[13px]">
      {LEDGER_MONTHS.map((m) => (
        <Link key={m} href={`${base}&months=${m}`} scroll={false}
          className={cn(m === months ? "font-medium text-foreground" : "text-tertiary-foreground hover:text-foreground")}>
          {m === 0 ? "All time" : m === 1 ? "This month" : m === 12 ? "1 year" : `${m} months`}
        </Link>
      ))}
    </div>
  );
  if (!ledger) return <Card title={title} note={name} action={periods}><Empty>Tally can&apos;t be reached right now, and this ledger hasn&apos;t been read before. Try again once Tally is open on the server.</Empty></Card>;
  const rows = [...ledger.entries].reverse();
  // several Tally ledgers of the party put together: which ledger each entry is in
  const many = "ledgers" in ledger ? (ledger as DistLedger & { ledgers: string[]; missing: string[] }) : null;
  const at = (id: number) => `${base}&months=${months}&v=${id}`;
  const back = `${base}&months=${months}`;
  // the open voucher, and the ones before / after it in the ledger (newest first, as listed)
  const withV = rows.filter((e) => e.voucher);
  const oi = open ? withV.findIndex((e) => e.voucher!.id === open) : -1;
  const shown = oi >= 0 ? withV[oi] : null;
  return (
    <>
      <Stats items={[
        { label: ledger.closing < -0.005 ? "Paid in advance" : "Outstanding", value: rs(Math.abs(ledger.closing)), note: ledger.stale ? `Tally off · as on ${readTime(ledger.readAt)}` : `Tally · ${readTime(ledger.readAt)}` },
        { label: "Opening", value: owedText(ledger.opening), note: day(ledger.from) ?? undefined },
        { label: "Billed", value: rs(ledger.totals.debit), note: count(ledger.entries.filter((e) => e.debit > 0).length) },
        { label: "Paid & credited", value: rs(ledger.totals.credit), note: count(ledger.entries.filter((e) => e.credit > 0).length) },
        { label: "Closing", value: owedText(ledger.closing), note: day(ledger.to) ?? undefined },
      ]} />
      <Card title={title} action={periods} note={[
        many ? `${many.ledgers.join(" · ")} — every entry in date order, whichever ledger it is in` : name,
        many?.missing.length ? `Not readable right now: ${many.missing.join(", ")}` : null,
        ledger.partial ? `older entries are still being copied from Tally: shown from ${day(ledger.from)}` : null,
      ].filter(Boolean).join(" · ")}>
        {rows.length ? (
          <Table head={many ? ["Date", "Ledger", "Entry", "Voucher no.", "Particulars", "Debit", "Credit", "Balance"] : ["Date", "Entry", "Voucher no.", "Particulars", "Debit", "Credit", "Balance"]} right={many ? [5, 6, 7] : [4, 5, 6]}>
            {rows.map((e, i) => {
              const v = e.voucher;
              const kind = LEDGER_KIND[(v?.type ?? e.type).toLowerCase()] ?? v?.type ?? e.type;
              // a row opens its voucher full screen; the link keeps the period
              const href = v ? at(v.id) : back;
              return (
                <tr key={i} className={cn(v && v.id === open && "bg-muted/40")}>
                  <td className={`${td} whitespace-nowrap`}>{day(e.date)}</td>
                  {many ? <td className={`${td} whitespace-nowrap text-foreground/70`}>{e.from}</td> : null}
                  <td className={td}>{v ? <Link href={href} scroll={false} className="underline-offset-4 hover:underline">{kind}</Link> : kind}</td>
                  <td className={`${td} whitespace-nowrap font-mono text-[12px]`}>{v ? <Link href={href} scroll={false} className="hover:underline">{v.number}</Link> : null}</td>
                  <td className={`${td} text-foreground/70`}>{e.particulars || ""}</td>
                  <td className={tdNum}>{e.debit ? rs(e.debit) : ""}</td>
                  <td className={tdNum}>{e.credit ? rs(e.credit) : ""}</td>
                  <td className={`${tdNum} text-foreground/70`}>{owedText(e.balance)}</td>
                </tr>
              );
            })}
          </Table>
        ) : <Empty>Nothing in this period.</Empty>}
      </Card>
      {shown ? (
        <VoucherSheet close={back} prev={oi + 1 < withV.length ? at(withV[oi + 1].voucher!.id) : null} next={oi > 0 ? at(withV[oi - 1].voucher!.id) : null}>
          <Voucher v={shown.voucher!} party={name} balance={shown.balance}
            kind={LEDGER_KIND[shown.voucher!.type.toLowerCase()] ?? shown.voucher!.type} />
        </VoucherSheet>
      ) : null}
    </>
  );
}


const money = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** One voucher as Tally holds it: its items, every ledger line (sales, taxes, round off, bank), the bills it settles. */
function Voucher({ v, kind, party, balance }: { v: TallyVoucher; kind: string; party: string; balance: number }) {
  const label = "text-[12px] text-tertiary-foreground";
  const cell = "py-2.5 pr-4 align-top last:pr-0";
  const num = "py-2.5 pr-4 text-right tabular-nums whitespace-nowrap last:pr-0";
  const d = v.details ?? {};
  const facts: Array<[string, React.ReactNode]> = ([
    ["Voucher type", v.type],
    ["Date", day(v.date)],
    ["Party ledger", party],
    ["Reference", v.reference ? `${v.reference}${d.referenceDate ? ` · ${day(d.referenceDate)}` : ""}` : null],
    ["Place of supply", d.placeOfSupply],
    ["Balance after", owedText(balance)],
  ] as Array<[string, React.ReactNode]>).filter(([, x]) => x);
  const more: Array<[string, React.ReactNode]> = ([
    ["IRN", d.irn ? <span className="break-all font-mono text-[12px]">{d.irn}</span> : null],
    ["Ack no.", d.ackNo ? `${d.ackNo}${d.ackDate ? ` · ${day(d.ackDate)}` : ""}` : null],
    ["Dispatch doc no.", d.dispatchDoc],
    ["Dispatched through", d.dispatchedThrough],
    ["Destination", d.destination],
    ["Vehicle no.", d.vehicle],
    ["Order no.", d.orderRef],
    ["Terms of delivery", d.terms],
    ["Payment due", d.dueDate],
    ["Our GSTIN", d.ourGstin ? <span className="font-mono text-[13px]">{d.ourGstin}</span> : null],
    ["Entered by", d.enteredBy],
    ["Last changed", d.alteredAt ? `${day(d.alteredAt.slice(0, 10))}, ${d.alteredAt.slice(11)}` : null],
  ] as Array<[string, React.ReactNode]>).filter(([, x]) => x);
  const parties = ([["Bill to", d.billTo], ["Ship to", d.shipTo], ["Dispatch from", d.dispatchFrom]] as Array<[string, VoucherParty | undefined]>).filter(([, p]) => p);
  const godowns = v.items.some((it) => it.godown);
  const hsns = v.items.some((it) => it.hsn);
  return (
    <div className="space-y-8 text-[14px]">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-5">
        <div>
          <div className={label}>{kind}</div>
          <h2 className="mt-0.5 font-mono text-[22px] font-semibold tracking-tight text-foreground">{v.number || "No number"}</h2>
        </div>
        <div className="text-right">
          <div className={label}>{v.partyAmount >= 0 ? "Billed" : "Received / credited"}</div>
          <div className="text-[26px] font-semibold tabular-nums text-foreground">{money(Math.abs(v.partyAmount))}</div>
        </div>
      </header>
      <dl className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-3">
        {facts.map(([k, x]) => <div key={k}><dt className={label}>{k}</dt><dd className="mt-0.5 text-foreground">{x}</dd></div>)}
      </dl>
      {parties.length ? (
        <div className="grid gap-x-10 gap-y-6 border-t border-border pt-5 sm:grid-cols-2 lg:grid-cols-3">
          {parties.map(([k, p]) => (
            <section key={k}>
              <h3 className={label}>{k}</h3>
              <div className="mt-1 font-semibold text-foreground">{p!.name}</div>
              {p!.address.map((a, j) => <div key={j} className="text-foreground/80">{a}</div>)}
              {[p!.place, [p!.state, p!.pincode].filter(Boolean).join(" - "), p!.country !== "India" ? p!.country : null].filter(Boolean).length
                ? <div className="text-foreground/80">{[p!.place, [p!.state, p!.pincode].filter(Boolean).join(" - "), p!.country !== "India" ? p!.country : null].filter(Boolean).join(", ")}</div> : null}
              {p!.gstin ? <div className="mt-1 text-foreground/80">GSTIN <span className="font-mono text-[13px] text-foreground">{p!.gstin}</span>{p!.regType ? <span className="text-tertiary-foreground"> · {p!.regType}</span> : null}</div> : null}
            </section>
          ))}
        </div>
      ) : null}
      {v.items.length ? (
        <section>
          <h3 className="mb-1 text-[13px] font-semibold text-foreground">Items</h3>
          {/* phone: each item a block with its details labelled, nothing squeezed */}
          <ol className="divide-y divide-border border-t border-border sm:hidden">
            {v.items.map((it, j) => (
              <li key={j} className="py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="text-[15px] font-semibold leading-snug text-foreground"><span className="mr-1.5 text-tertiary-foreground">{j + 1}.</span>{it.name}</div>
                  <div className="shrink-0 text-[15px] font-semibold tabular-nums text-foreground">{money(it.amount)}</div>
                </div>
                <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-[14px]">
                  {([
                    ["Quantity", it.qty],
                    ["Rate", it.rate ? `${it.rate}${it.discount ? ` · ${it.discount}% off` : ""}` : null],
                    ["HSN", it.hsn],
                    ["Batch", it.batch],
                    ["Godown", it.godown],
                  ] as Array<[string, string | null | undefined]>).filter(([, x]) => x).map(([k, x]) => (
                    <div key={k} className="min-w-0"><dt className="text-[12px] text-tertiary-foreground">{k}</dt><dd className="break-words text-foreground">{x}</dd></div>
                  ))}
                </dl>
              </li>
            ))}
          </ol>
          {/* larger screens: the table */}
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full">
              <thead><tr className={label}>
                <th className={`${cell} w-8 text-left font-normal`}>#</th>
                <th className={`${cell} text-left font-normal`}>Item</th>
                {hsns ? <th className={`${cell} text-left font-normal`}>HSN</th> : null}
                <th className={`${cell} text-left font-normal`}>Batch</th>
                {godowns ? <th className={`${cell} text-left font-normal`}>Godown</th> : null}
                <th className={`${num} font-normal`}>Quantity</th><th className={`${num} font-normal`}>Rate</th><th className={`${num} font-normal`}>Amount</th>
              </tr></thead>
              <tbody>
                {v.items.map((it, j) => (
                  <tr key={j} className="border-t border-border">
                    <td className={`${cell} text-tertiary-foreground`}>{j + 1}</td>
                    <td className={cell}>{it.name}</td>
                    {hsns ? <td className={`${cell} font-mono text-[12px] text-foreground/70`}>{it.hsn}</td> : null}
                    <td className={`${cell} font-mono text-[12px] text-foreground/70`}>{it.batch}</td>
                    {godowns ? <td className={`${cell} text-foreground/70`}>{it.godown}</td> : null}
                    <td className={num}>{it.qty}</td>
                    <td className={num}>{it.rate}{it.discount ? ` · ${it.discount}% off` : ""}</td>
                    <td className={num}>{money(it.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      {v.lines.length ? (
        <section>
          <h3 className="mb-1 text-[13px] font-semibold text-foreground">Accounts</h3>
          <table className="w-full">
            <tbody>
              {v.lines.map((l, j) => (
                <tr key={j} className="border-t border-border">
                  <td className={cell}>{l.ledger}</td>
                  <td className={num}>{money(Math.abs(l.amount))}</td>
                </tr>
              ))}
              <tr className="border-t-2 border-foreground/40 font-semibold">
                <td className={cell}>Total</td>
                <td className={num}>{money(Math.abs(v.partyAmount))}</td>
              </tr>
            </tbody>
          </table>
        </section>
      ) : null}
      {v.bills.length ? (
        <section>
          <h3 className="mb-1 text-[13px] font-semibold text-foreground">Bill-wise</h3>
          <table className="w-full">
            <tbody>
              {v.bills.map((b, j) => (
                <tr key={j} className="border-t border-border">
                  <td className={`${cell} text-foreground/70`}>{b.type === "Agst Ref" ? "Against" : b.type}</td>
                  <td className={`${cell} font-mono text-[13px]`}>{b.name}</td>
                  <td className={num}>{money(b.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
      {v.narration ? (
        <section>
          <h3 className="mb-1 text-[13px] font-semibold text-foreground">Narration</h3>
          <p className="break-words text-foreground/80">{v.narration}</p>
        </section>
      ) : null}
      {more.length ? (
        <dl className="grid grid-cols-2 gap-x-8 gap-y-3 border-t border-border pt-5 sm:grid-cols-3">
          {more.map(([k, x]) => <div key={k}><dt className={label}>{k}</dt><dd className="mt-0.5 text-foreground">{x}</dd></div>)}
        </dl>
      ) : null}
    </div>
  );
}

const KIND_LABEL: Record<string, string> = { order: "Order", record: "Record", self: "In the app", complaint: "Complaint", "sales return": "Sales return" };

function Timeline({ rows }: { rows: TimelineItem[] }) {
  if (!rows.length) return <Empty>Nothing has happened yet.</Empty>;
  const days = rows.map((r) => day(r.at) ?? "");
  return (
    <ol>
      {rows.map((r, i) => {
        const head = i === 0 || days[i] !== days[i - 1] ? days[i] : null;
        return (
          <li key={i}>
            {head ? <div className="pt-4 pb-1 text-[12px] font-medium text-tertiary-foreground first:pt-1">{head}</div> : null}
            <div className="grid grid-cols-[3.5rem_6rem_minmax(0,1fr)] gap-3 border-b border-border py-2 text-[13px]">
              <span className="tabular-nums text-tertiary-foreground">{new Date(r.at).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })}</span>
              <span className="text-tertiary-foreground">{KIND_LABEL[r.kind] ?? r.kind}</span>
              <span className="min-w-0">
                {r.href ? <A href={r.href}>{r.text}</A> : <span className="text-foreground">{r.text}</span>}
                {r.actor ? <span className="text-tertiary-foreground"> · {r.actor}</span> : null}
              </span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const title = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

/** Who handles this customer, at a glance under the header: label above value; a missing one says "Not set". */
function AtAGlance({ items }: { items: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
      {items.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-[12px] text-tertiary-foreground">{label}</dt>
          <dd className="mt-0.5 truncate text-[14px] font-medium text-foreground">{value ?? <span className="font-normal text-tertiary-foreground">Not set</span>}</dd>
        </div>
      ))}
    </dl>
  );
}
