import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, UserRound } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Panel, Tiles } from "@/components/dash/Dash";
import { customerDetail } from "@/lib/d2c/sales";
import { STATUS_LABEL } from "@/lib/shop/pricing";
import { labelOf, productLabels } from "@/lib/products/names";
import { ProductLine } from "@/components/products/Product";
import { WalletAdjust } from "@/components/d2c/WalletAdjust";
import { cookies } from "next/headers";
import { userFromToken } from "@/lib/access-server";
import { atLeast, levelFor } from "@/lib/access";
import { one } from "@/lib/db";
import { WALLET_LABEL, walletOf } from "@/lib/shop/wallet";
import { listAddresses } from "@/lib/shop/addresses";

export const dynamic = "force-dynamic";

const rs = (n: number) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const date = (d: Date | string | null) =>
  d ? new Date(d).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "—";
const when = (d: Date) => new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const FREQ: Record<string, string> = { daily: "Daily", alternate: "Alternate days", weekdays: "Chosen days", every_n: "Every few days", skip_n: "Daily, skip some" };

/** One D2C customer: account, numbers, every order, subscriptions and favourite products. */
export default async function D2cCustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  const d = Number.isInteger(id) ? await customerDetail(id) : null;
  if (!d) notFound();
  const { customer: c, orders, subs, products } = d;
  const me = await userFromToken((await cookies()).get("session")?.value);
  const canEdit = !!me && atLeast(levelFor(me, "d2c.customers"), "edit");
  const [labels, wallet, extra, addresses] = await Promise.all([
    productLabels(),
    walletOf(id, 50),
    one<{ email: string | null; area: string | null; society: string | null; city: string | null; alt_phone: string | null; legacy_id: string | null;
          imported_at: Date | null; claimed: boolean; blocked: boolean; legacy: Record<string, string> | null;
          dob: string | null; anniversary: string | null; referral_code: string | null; referred_by: string | null; referred: number }>(
      `select email, area, society, city, alt_phone, legacy_id, imported_at, pin_hash is not null as claimed, blocked, legacy,
              dob::text as dob, anniversary::text as anniversary, referral_code,
              (select a.name || ' · ' || a.phone from shop_referral r join shop_customer a on a.id = r.referrer_id where r.friend_id = shop_customer.id) as referred_by,
              (select count(*)::int from shop_referral r where r.referrer_id = shop_customer.id) as referred
         from shop_customer where id = $1`, [id],
    ),
    listAddresses(id),
  ]);
  const cancelled = orders.filter((o) => o.status === "cancelled").length;

  return (
    <div className="flex flex-1 flex-col bg-background p-4 md:p-6">
      <div className="mx-auto w-full max-w-7xl space-y-4">
        <Link href="/d2c/customers" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /> Customer Master</Link>
        <PageHeader icon={UserRound} title={c.name} subtitle={`+91 ${c.phone}  ·  Joined ${date(c.joined)}${c.last_login ? `  ·  Last signed in ${date(c.last_login)}` : ""}${extra?.imported_at ? (extra.claimed ? "  ·  Imported, account claimed" : "  ·  Imported, not claimed in the app yet") : ""}${extra?.blocked ? "  ·  BLOCKED" : ""}`} />
        <Tiles
          items={[
            { label: "Orders", value: String(c.orders), note: cancelled ? `${cancelled} cancelled` : undefined },
            { label: "Total spend", value: rs(c.spend) },
            { label: "Average order", value: rs(c.orders ? c.spend / c.orders : 0) },
            { label: "First order", value: date(c.first_order) },
            { label: "Last order", value: date(c.last_order) },
            { label: "Active subscriptions", value: String(c.subscriptions) },
            { label: "Gaia wallet", value: rs(wallet.balance), note: wallet.balance < 0 ? "owed to Gaia" : undefined },
          ]}
        />
        <div className="grid gap-4 lg:grid-cols-3">
          <Panel title="Address">
            {addresses.length === 0 ? <p className="text-sm text-muted-foreground">No address saved.</p> : (
              <ul className="space-y-2 text-sm">
                {addresses.map((a) => (
                  <li key={a.id}>
                    <span className="block text-xs text-muted-foreground">{a.label}{a.isDefault ? " · main address" : ""}</span>
                    {a.address}{a.pincode ? ` - ${a.pincode}` : ""}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Buys most" description="By what they have spent on it.">
            {products.length === 0 ? <p className="text-sm text-muted-foreground">Nothing yet.</p> : (
              <ul className="space-y-1.5 text-sm">
                {products.map((p) => (
                  <li key={p.sku} className="flex items-center justify-between gap-3"><span className="min-w-0 truncate"><ProductLine p={labelOf(labels, p.sku, p.name)} count={p.qty} /></span><span className="num font-medium">{rs(p.amount)}</span></li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Subscriptions">
            {subs.length === 0 ? <p className="text-sm text-muted-foreground">None.</p> : (
              <ul className="space-y-2 text-sm">
                {subs.map((s) => (
                  <li key={s.id} className="flex justify-between gap-3">
                    <span><ProductLine p={labelOf(labels, s.sku_code)} count={s.qty} /><span className="block text-xs text-muted-foreground">{FREQ[s.frequency] ?? s.frequency} · from {date(s.start_date)}{s.end_date ? ` to ${date(s.end_date)}` : ""}</span></span>
                    <span className="text-xs font-semibold capitalize text-muted-foreground">{s.status}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <div className="grid gap-4 lg:grid-cols-3">
          <Panel title={`Gaia wallet · ${rs(wallet.balance)}`} description="Every rupee in or out, newest first. Orders paid from the wallet come back here when cancelled.">
            {wallet.txns.length === 0 ? <p className="text-sm text-muted-foreground">No wallet entries yet.</p> : (
              <ul className="divide-y divide-border text-sm">
                {wallet.txns.map((t) => (
                  <li key={t.id} className="flex items-start justify-between gap-3 py-2">
                    <span className="min-w-0">
                      <span className="block">{WALLET_LABEL[t.kind]}{t.orderNo ? ` · ${t.orderNo}` : ""}{t.complaintNo ? ` · ${t.complaintNo}` : ""}</span>
                      <span className="block text-xs text-muted-foreground">{when(t.at)}{t.byName ? ` · ${t.byName}` : ""}{t.note && t.kind !== "order_refund" ? ` · ${t.note}` : ""}</span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className={`num block font-medium ${t.amount < 0 ? "" : "text-emerald-700"}`}>{t.amount < 0 ? "−" : "+"}{rs(Math.abs(t.amount))}</span>
                      <span className="num block text-xs text-muted-foreground">{rs(t.balanceAfter)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {canEdit ? <WalletAdjust customerId={id} /> : null}
          </Panel>
          <Panel title="Details" description={extra?.imported_at ? `Brought over from the old system on ${date(extra.imported_at)}${extra.legacy_id ? ` (old id ${extra.legacy_id})` : ""}.` : undefined}>
            <dl className="space-y-1.5 text-sm">
              {([
                ["Email", extra?.email], ["Society", extra?.society], ["Area", extra?.area], ["City", extra?.city], ["Other number", extra?.alt_phone],
                ["Date of birth", extra?.dob ? date(extra.dob) : null], ["Anniversary", extra?.anniversary ? date(extra.anniversary) : null],
                ["Referral code", extra?.referral_code], ["Friends brought", extra?.referred ? String(extra.referred) : null], ["Joined through", extra?.referred_by],
              ] as const).filter(([, v]) => v).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3"><dt className="text-muted-foreground">{k}</dt><dd className="text-right">{v}</dd></div>
              ))}
            </dl>
          </Panel>
          {extra?.legacy ? (
            <Panel title="From the old system" description="As it was there - kept for reference, not used by the app.">
              <dl className="space-y-1.5 text-sm">
                {Object.entries(extra.legacy).filter(([, v]) => v !== "" && v !== null).map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3"><dt className="text-muted-foreground">{k}</dt><dd className="text-right">{String(v)}</dd></div>
                ))}
              </dl>
            </Panel>
          ) : null}
        </div>

        <Panel title={`Orders · ${orders.length}`}>
          <div className="-mx-4 -mb-4 overflow-x-auto border-t border-border">
            <table className="w-full text-sm">
              <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
                <tr>{["Order", "Placed", "Items", "Payment", "Total", "Status"].map((h) => <th key={h} className={`whitespace-nowrap px-3 py-2 font-semibold ${h === "Total" ? "text-right" : ""}`}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id} className="border-t border-border align-top hover:bg-muted/40">
                    <td className="whitespace-nowrap px-3 py-2">
                      <Link href={`/app-orders/d2c/${o.id}`} className="font-mono text-xs font-semibold text-primary hover:underline">{o.order_no}</Link>
                      {o.subscription_day ? <div className="mt-0.5 w-fit rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">SUBSCRIPTION</div> : null}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{when(o.created_at)}</td>
                    <td className="min-w-64 px-3 py-2">{o.items}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{o.payment_method === "online" ? "Online" : o.payment_method === "wallet" ? "Gaia wallet" : o.payment_method === "prepaid" ? "Subscription pack" : o.payment_method === "autopay" ? "Autopay" : "Cash"}</td>
                    <td className="num whitespace-nowrap px-3 py-2 text-right font-medium">{rs(o.total)}</td>
                    <td className="whitespace-nowrap px-3 py-2">{STATUS_LABEL[o.status] ?? o.status}</td>
                  </tr>
                ))}
                {orders.length === 0 ? <tr><td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">No orders yet.</td></tr> : null}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>
    </div>
  );
}
