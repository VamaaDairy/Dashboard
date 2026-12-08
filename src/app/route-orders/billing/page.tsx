import Link from "next/link";
import { cookies } from "next/headers";
import { Download } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { userFromToken } from "@/lib/access-server";
import { atLeast, levelFor } from "@/lib/access";
import { billingDay, billsOf, fyOf, nextVoucherNo, validDate } from "@/lib/route-orders/data";
import { addDays, COMPANY_STATE, type DraftBill } from "@/lib/route-orders/calc";
import { cancelBillAction, issueBillsAction } from "../actions";
import { ConfirmButton } from "../confirm-button";
import { inr2 } from "../parts";
import { labelOf, productLabels, type ProductLabel } from "@/lib/products/names";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

/** Black on white only: no fills, no boxes, no borders, no colour. */
const BLACK = "bg-foreground text-background hover:bg-foreground/85";
const qtyText = (n: number) => String(Number(Number(n).toFixed(4)));
const dmy = (d: string) => d.split("-").reverse().join("-");
const lines = (a: string | null | undefined) => (a ?? "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);

function Field({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="w-24 shrink-0">{k}</dt>
      <dd className="min-w-0 font-medium">{v || "Not set"}</dd>
    </div>
  );
}

/** One bill in full: who it is billed and shipped to, GST, every line and the totals, as it goes into Tally. */
function BillBody({ b, no, date, labels }: { b: DraftBill; no?: string; date?: string; labels: Map<number, ProductLabel> }) {
  const c = b.consignee;
  const state = b.state ?? "";
  const buyer = b.buyer ?? { address: null, gstin: null, pincode: null };
  return (
    <div className="space-y-6 pb-8 pl-0 pt-2 text-[13px] text-foreground md:pl-6">
      <dl className="grid gap-x-10 gap-y-1 md:grid-cols-3">
        <Field k="Invoice no." v={no ?? "Given when made"} />
        <Field k="Invoice date" v={date ? dmy(date) : "Given when made"} />
        <Field k="Voucher type" v="Sales" />
        <Field k="Route" v={b.routeName} />
        <Field k="Channel" v={b.channel} />
        <Field k="Orders" v={String(b.orderUids.length)} />
      </dl>

      <div className="grid gap-8 md:grid-cols-2">
        <section>
          <h4 className="mb-2 font-semibold uppercase tracking-wide">Billed to</h4>
          <dl className="space-y-1">
            <Field k="Ledger" v={b.ledger} />
            {b.partyName !== b.ledger ? <Field k="Customer" v={b.partyName} /> : null}
            <Field k="Address" v={lines(buyer.address).length ? lines(buyer.address).map((a) => <span key={a} className="block">{a}</span>) : null} />
            <Field k="State" v={state} />
            <Field k="Pincode" v={buyer.pincode} />
            <Field k="GSTIN" v={buyer.gstin ? <span className="font-mono">{buyer.gstin}</span> : "None (unregistered)"} />
          </dl>
        </section>
        <section>
          <h4 className="mb-2 font-semibold uppercase tracking-wide">Shipped to (consignee)</h4>
          {c ? (
            <dl className="space-y-1">
              <Field k="Name" v={c.name} />
              <Field k="Address" v={lines(c.address).length ? lines(c.address).map((a) => <span key={a} className="block">{a}</span>) : null} />
              <Field k="State" v={c.state} />
              <Field k="Pincode" v={c.pincode} />
              <Field k="GSTIN" v={c.gstin ? <span className="font-mono">{c.gstin}</span> : "None"} />
            </dl>
          ) : <p>Same as billed to.</p>}
        </section>
      </div>

      <dl className="grid gap-x-10 gap-y-1 md:grid-cols-3">
        <Field k="Place of supply" v={state} />
        <Field k="Supply from" v={COMPANY_STATE} />
        <Field k="Tax" v={b.interstate ? "IGST (other state)" : "CGST + SGST (same state)"} />
      </dl>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-[13px]">
          <thead>
            <tr className="font-semibold">
              <th className="py-1.5 pr-4">#</th>
              <th className="py-1.5 pr-4">Product</th>
              <th className="py-1.5 pr-4">Tally item</th>
              <th className="py-1.5 pr-4">Sales ledger</th>
              <th className="py-1.5 pr-4 text-right">Qty</th>
              <th className="py-1.5 pr-4 text-right">Pieces</th>
              <th className="py-1.5 pr-4 text-right">Rate (no GST)</th>
              <th className="py-1.5 pr-4 text-right">Taxable</th>
              <th className="py-1.5 pr-4 text-right">GST</th>
              <th className="py-1.5 pr-4 text-right">GST ₹</th>
              <th className="py-1.5 pr-4">Batch</th>
            </tr>
          </thead>
          <tbody>
            {b.lines.map((l, i) => {
              const p = labelOf(labels, l.sku, l.name);
              return (
                <tr key={i} className="align-top">
                  <td className="py-1 pr-4 tabular-nums">{i + 1}</td>
                  <td className="py-1 pr-4"><span className="font-mono">{p.sku}</span> {p.name}</td>
                  <td className="py-1 pr-4">{l.item}</td>
                  <td className="py-1 pr-4">{l.ledger}</td>
                  <td className="whitespace-nowrap py-1 pr-4 text-right tabular-nums">{qtyText(l.qty)} {l.unit}</td>
                  <td className="py-1 pr-4 text-right tabular-nums">{l.pieces}</td>
                  <td className="whitespace-nowrap py-1 pr-4 text-right tabular-nums">{inr2(l.rate)}/{l.unit}</td>
                  <td className="whitespace-nowrap py-1 pr-4 text-right tabular-nums">{inr2(l.amount)}</td>
                  <td className="py-1 pr-4 text-right tabular-nums">{l.gst}%</td>
                  <td className="whitespace-nowrap py-1 pr-4 text-right tabular-nums">{inr2((l.amount * l.gst) / 100)}</td>
                  <td className="py-1 pr-4">{l.batch ?? "Primary Batch"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <dl className="ml-auto w-full max-w-xs space-y-1 tabular-nums">
        {([["Taxable", b.taxable], ...(b.interstate ? [["IGST", b.igst]] : [["CGST", b.cgst], ["SGST", b.sgst]]), ["Round off", b.roundoff]] as Array<[string, number]>).map(([k, v]) => (
          <div key={k} className="flex justify-between"><dt>{k}</dt><dd>{inr2(v)}</dd></div>
        ))}
        <div className="flex justify-between pt-1 text-[15px] font-semibold"><dt>Invoice total</dt><dd>{inr2(b.total)}</dd></div>
      </dl>

      {b.issues.length || b.warnings.length ? (
        <div className="space-y-0.5">
          {b.issues.map((w) => <p key={w} className="font-semibold">Fix first: {w}</p>)}
          {b.warnings.map((w) => <p key={w}>Check: {w}</p>)}
        </div>
      ) : null}
    </div>
  );
}

/** A bill's one line, opening to the bill in full. */
function Row({ open, no, name, gstin, state, route, note, total, struck, children }: {
  open: boolean; no?: string; name: string; gstin: string | null; state: string | null; route: string | null; note?: string; total: number; struck?: boolean; children: React.ReactNode;
}) {
  return (
    <details open={open} className="group">
      <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-6 gap-y-0.5 py-2.5 text-[14px] text-foreground [&::-webkit-details-marker]:hidden">
        <span className="w-4 select-none group-open:rotate-90">›</span>
        {no !== undefined ? <span className="w-36 font-mono text-[13px]">{no}</span> : null}
        <span className={cn("min-w-56 flex-1 font-medium", struck && "line-through")}>{name}</span>
        <span className="w-44 font-mono text-[12px]">{gstin ?? "No GSTIN"}</span>
        <span className="w-28">{state ?? "No state"}</span>
        <span className="w-32">{route ?? "No route"}</span>
        {note ? <span className="w-32">{note}</span> : null}
        <span className="w-28 text-right font-semibold tabular-nums">{inr2(total)}</span>
      </summary>
      {children}
    </details>
  );
}

export default async function BillingPage({ searchParams }: { searchParams: Promise<{ date?: string; msg?: string; error?: string; open?: string }> }) {
  const sp = await searchParams;
  const date = validDate(sp.date);
  const open = sp.open === "1";
  const me = await userFromToken((await cookies()).get("session")?.value);
  const canEdit = !!me && atLeast(levelFor(me, "routeorders.billing"), "edit");
  // the office bills the day's loads the evening before delivery, as Tally's bills show
  const billDate = addDays(date, -1);
  const [day, bills, next, labels] = await Promise.all([billingDay(date), billsOf(date), nextVoucherNo(billDate), productLabels()]);
  const live = bills.filter((b) => b.status === "issued");
  const readyTotal = day.ready.reduce((s, b) => s + b.total, 0);
  const here = (o: boolean) => `/route-orders/billing?date=${date}${o ? "&open=1" : ""}`;

  return (
    <div className="flex flex-1 flex-col bg-background p-4 text-foreground md:p-8">
      <div className="w-full space-y-10">
        <PageHeader title="Sales invoices" subtitle="The day's fixed orders (sent by MIS) made into sales invoices, in one Tally file that makes them all in one import." />

        <div className="flex flex-wrap items-end gap-x-10 gap-y-4">
          <form action="/route-orders/billing" className="flex items-end gap-2">
            <label className="text-[13px] font-medium">Delivery date
              <Input key={date} type="date" name="date" defaultValue={date} className="mt-1 h-9 w-44" />
            </label>
            <Button type="submit" className={BLACK}>Show</Button>
          </form>
          <dl className="flex flex-wrap gap-x-10 gap-y-2 text-[13px]">
            {([["Ready to make", `${day.ready.length} · ${inr2(readyTotal)}`], ["Held up", String(day.blocked.length)], ["Not fixed by MIS yet", String(day.notFixedOrders)],
              ["Invoices made", `${live.length} · ${inr2(live.reduce((s, b) => s + Number(b.total), 0))}`]] as const).map(([k, v]) => (
              <div key={k}><dt>{k}</dt><dd className="text-[18px] font-semibold tabular-nums">{v}</dd></div>
            ))}
          </dl>
        </div>

        {sp.msg || sp.error ? <p className="text-[14px] font-semibold">{sp.msg ?? sp.error}</p> : null}
        {day.notFixedOrders ? (
          <p className="text-[14px]">
            {day.notFixedOrders} order{day.notFixedOrders === 1 ? " is" : "s are"} for this day but not sent to Logistics yet. <Link href={`/route-orders?date=${date}`} className="font-semibold underline">Send them from the route sheet</Link> to bill them.
          </p>
        ) : null}
        {day.otherSupplierOrders ? <p className="text-[13px]">{day.otherSupplierOrders} order{day.otherSupplierOrders === 1 ? " is" : "s are"} supplied by a distributor, not the plant, so not billed here.</p> : null}
        <p className="text-[13px]">
          Click a bill to see it in full. <Link href={here(!open)} className="font-semibold underline">{open ? "Close every bill" : "Open every bill"}</Link>
        </p>

        {day.blocked.length ? (
          <section>
            <h2 className="text-[16px] font-semibold">Held up</h2>
            <p className="mb-2 text-[13px]">Left out of the file until fixed, so the import doesn&apos;t stop on them. <Link href="/route-orders/masters" className="font-semibold underline">Fix in Customers & products</Link></p>
            {day.blocked.map((b) => (
              <Row key={b.key} open={open} name={b.partyName} gstin={b.buyer.gstin} state={b.state} route={b.routeName} total={b.total}>
                <BillBody b={b} labels={labels} />
              </Row>
            ))}
          </section>
        ) : null}

        <section>
          <h2 className="text-[16px] font-semibold">Ready to make</h2>
          <p className="mb-2 text-[13px]">{day.ready.length} bill{day.ready.length === 1 ? "" : "s"}. Rates are the ones on the orders. Every line goes on Primary Batch for now.</p>
          {day.ready.length ? (
            <>
              {day.ready.map((b) => (
                <Row key={b.key} open={open} name={`${b.partyName}${b.part ? ` (${b.part === "MILK" ? "Milk" : "Other"})` : ""}`} gstin={b.buyer.gstin} state={b.state} route={b.routeName}
                  note={b.warnings.length ? "Check" : undefined} total={b.total}>
                  <BillBody b={b} labels={labels} />
                </Row>
              ))}
              {canEdit ? (
                <form action={issueBillsAction} className="flex flex-wrap items-end gap-4 pt-6">
                  <input type="hidden" name="date" value={date} />
                  <label className="text-[13px] font-medium">Invoice date
                    <Input type="date" name="billDate" defaultValue={billDate} max={date} required className="mt-1 h-9 w-44" />
                  </label>
                  <label className="text-[13px] font-medium">First bill number
                    <Input type="number" name="startNo" min={1} defaultValue={next} required className="mt-1 h-9 w-32" />
                  </label>
                  <p className="self-center text-[13px]">VD/{fyOf(billDate)}/{next} is the next number free in Tally too.</p>
                  <Button type="submit" className={BLACK}>Make {day.ready.length} invoice{day.ready.length === 1 ? "" : "s"}</Button>
                </form>
              ) : null}
            </>
          ) : <p className="py-4 text-[14px]">No fixed orders waiting to be billed for this date.</p>}
        </section>

        <section>
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 className="text-[16px] font-semibold">Invoices made</h2>
            {live.length ? <a href={`/route-orders/billing/xml?date=${date}`} className={cn(buttonVariants(), BLACK)}><Download className="size-4" /> Download Tally XML</a> : null}
          </div>
          <p className="mb-2 text-[13px]">One file for the whole day: in Tally, Gateway of Tally &gt; Import &gt; Transactions, and pick it once.</p>
          {bills.length ? bills.map((b) => (
            <Row key={b.id} open={open} no={b.voucher_no} name={b.party_name} gstin={b.data.buyer?.gstin ?? null} state={b.data.state} route={b.route_name}
              note={b.status === "cancelled" ? "Cancelled" : b.exported_at ? "Downloaded" : "Not downloaded"} total={Number(b.total)} struck={b.status === "cancelled"}>
              <BillBody b={b.data} no={b.voucher_no} date={b.voucher_date} labels={labels} />
              <div className="flex flex-wrap items-center gap-4 pb-8 text-[13px] md:pl-6">
                <span>Made by {b.created_by}</span>
                {canEdit && b.status === "issued" ? (
                  <form action={cancelBillAction}>
                    <input type="hidden" name="id" value={b.id} />
                    <input type="hidden" name="date" value={date} />
                    <ConfirmButton className="h-auto px-0 text-foreground underline" variant="link" message={`Cancel bill ${b.voucher_no}? Its orders can then be billed again. If a stockist's order is on two bills, both are cancelled. If it's already in Tally, cancel it there too.`}>Cancel bill</ConfirmButton>
                  </form>
                ) : null}
              </div>
            </Row>
          )) : <p className="py-4 text-[14px]">No invoices made for this date.</p>}
        </section>
      </div>
    </div>
  );
}
