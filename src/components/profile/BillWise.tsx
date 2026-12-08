import Link from "next/link";
import { Card, Empty, Stats, Table, day, td, tdNum } from "@/components/profile/parts";
import { billStatus, type BillRow, type BillStatus, type BillWise, type Column } from "@/lib/tally/bill-wise";
import { ledgerTag } from "@/lib/tally/ledger-family";
import { VoucherSheet } from "@/components/profile/VoucherSheet";
import { paidByThem, type PaidByThem, type Statement } from "@/lib/tally/party-statement";
import { cn } from "@/lib/utils";

const money = (n: number) => (Math.abs(n) < 0.005 ? "" : n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const total = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const BILL_FILTERS = [
  { key: "all", label: "All" },
  { key: "disputed", label: "Disputed" },
  { key: "unpaid", label: "Unpaid" },
  { key: "gst", label: "GST held" },
  { key: "settled", label: "Settled" },
  { key: "check", label: "Check in Tally" },
  { key: "notin", label: "Not in their statement" },
] as const;
export type BillFilter = (typeof BILL_FILTERS)[number]["key"];

const STATUS: Record<BillStatus, string> = { settled: "Settled", short: "Short paid", over: "Paid more", unpaid: "Unpaid" };
const COLUMN: Record<Column, string> = { bill: "Bill", payment: "Payment", cn: "Sales return / CN", tds: "TDS", gst: "GST held", other: "Other" };
const WHY: Record<BillWise["loose"][number]["why"], string> = {
  "on account": "On account",
  "their ref": "Their reference, not one of our bills",
  "hold without bill": "GST hold, bill not found",
  "not split": "Not split between bills yet: check in Tally",
  repeat: "Same bill no. twice on this date: counted once on the bill",
};

/** With their statement, a bill is paid or not by their file alone, not by the payments in Tally. */
const THEIR_STATUS: Record<PaidByThem, string> = { settled: "Settled (Reliance)", owes: "Unpaid (Reliance)", missing: "Not in their statement", returned: "Not in their statement · CN for all of it", before: "Before their statement" };

const matches = (b: BillRow, f: BillFilter, st: Statement | null) => {
  const s = billStatus(b);
  if (st) {
    const p = paidByThem(st, b);
    if (f === "notin") return p.state === "missing";
    if (f === "unpaid") return p.state === "owes" || p.state === "missing";
    if (f === "settled") return p.state === "settled" || p.state === "returned";
    if (f === "gst") return (p.line?.gstHeld ?? 0) > 0.005;
  }
  if (f === "notin") return false;
  if (f === "disputed") return s === "short" || s === "over";
  if (f === "unpaid") return s === "unpaid";
  if (f === "gst") return b.gst > 0.005;
  if (f === "settled") return s === "settled";
  if (f === "check") return b.unsure;
  return true;
};

/**
 * The party's bills one by one, as its "Payment Details" sheet: bill amount, payment received, sales return / CN, TDS,
 * GST held back, and what is still outstanding, each with its date. Below them, what came in or went out on the
 * party's ledgers that is not against any of our bills (on account, their own references).
 */
export function BillWisePayments({ data, base, filter, from, to, find, open, full, title, statement = null, upload = null }: {
  data: BillWise; base: string; filter: BillFilter; from: string | null; to: string | null; find: string; open: string | null;
  /** shown over the whole screen, so every column fits */
  full: boolean; title: string;
  /** the party's own statement of our account (Reliance), set beside each bill */
  statement?: Statement | null;
  /** the form to upload that statement */
  upload?: React.ReactNode;
}) {
  const st = statement;
  const theirs = (b: BillRow) => (st ? paidByThem(st, b) : null);
  // the newest ledger's first bill: where the period starts unless another is picked
  const starts = new Map<string, string>();
  for (const b of data.bills) if (!starts.has(b.ledger) || b.date < starts.get(b.ledger)!) starts.set(b.ledger, b.date);
  const current = [...starts.values()].sort().at(-1) ?? null;
  const fromDay = from === "all" ? null : from ?? current;
  const inPeriod = (d: string) => (!fromDay || d >= fromDay) && (!to || d <= to);
  const q = find.trim().toLowerCase();
  // the current ledger also keeps older bills still open, as Tally's pending bills do
  const stillOpen = (b: BillRow) => {
    const p = theirs(b);
    return p ? p.state === "owes" || p.state === "missing" : Math.abs(b.outstanding) >= 1 || Math.abs(b.gst) >= 1;
  };
  const billIn = (b: BillRow) => inPeriod(b.date) || (!from && !to && stillOpen(b));
  const period = data.bills.filter((b) => billIn(b) && (!q || b.no.toLowerCase().includes(q)));
  const rows = period.filter((b) => matches(b, filter, st));
  const loose = data.loose.filter((l) => inPeriod(l.date) && (!q || (l.ref ?? l.number ?? "").toLowerCase().includes(q)));
  const sum = (list: BillRow[], k: "amount" | "payment" | "cn" | "tds" | "gst" | "other" | "outstanding") => list.reduce((t, b) => t + b[k], 0);
  const looseIn = loose.reduce((t, l) => t + l.amount, 0);
  const anyOther = rows.some((b) => Math.abs(b.other) >= 0.005);

  const keep = (over: Record<string, string | null>) => {
    const p = new URLSearchParams({ tab: "bills" });
    const all = { bw: filter === "all" ? null : filter, from, to, q: find || null, full: full ? "1" : null, ...over };
    for (const [k, v] of Object.entries(all)) if (v) p.set(k, v);
    return `${base}?${p}`;
  };
  const keyOf = (b: BillRow) => `${b.ledger}|${b.no}`;
  const link = "text-tertiary-foreground hover:text-foreground";
  const on = "font-medium text-foreground";

  const filters = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
      {BILL_FILTERS.filter((f) => f.key !== "notin" || st).map((f) => (
        <Link key={f.key} href={keep({ bw: f.key === "all" ? null : f.key, b: null })} scroll={false} className={cn(f.key === filter ? on : link)}>
          {f.label} <span className="tabular-nums">{period.filter((b) => matches(b, f.key, st)).length}</span>
        </Link>
      ))}
      {full ? null : <Link href={keep({ full: "1" })} scroll={false} className={link}>Full screen</Link>}
    </div>
  );

  const head = ["Date", "Ledger", "Bill no.", "Particulars", "Bill amt", "Payment received", "Paid on", "CN amt", "CN on", "TDS amt", "TDS on", "GST held", "GST on",
    ...(anyOther ? ["Other"] : []), "Outstanding", ...(st ? ["Reliance booked", "Unpaid as per Reliance"] : []), "Status"];
  const lastNum = anyOther ? 14 : 13;
  const numCols = [4, 5, 7, 9, 11, ...(anyOther ? [13] : []), lastNum, ...(st ? [lastNum + 1, lastNum + 2] : [])];
  // going by their statement alone: what they owe on bills in it, and our bills not in it at all
  const judged = st ? data.bills.filter((b) => b.amount > 0).map((b) => ({ b, p: paidByThem(st, b) })) : [];
  const of = (k: PaidByThem) => judged.filter((x) => x.p.state === k);
  const unpaidOf = (l: typeof judged) => l.reduce((t, x) => t + x.p.unpaid, 0);
  const theirSum = (k: "booked" | "unpaid") => rows.reduce((t, b) => {
    const p = theirs(b);
    return t + (k === "booked" ? p?.line?.booked ?? 0 : p?.unpaid ?? 0);
  }, 0);
  const dateCell = (d: string | null) => <td className={`${td} whitespace-nowrap text-foreground/70`}>{d ? day(d) : ""}</td>;

  const body = (
    <>
      <Stats items={[
        { label: "Bills", value: total(sum(period, "amount")), note: `${period.length} bills` },
        { label: "Payment received", value: total(sum(period, "payment")) },
        { label: "CN & TDS", value: total(sum(period, "cn") + sum(period, "tds") + sum(period, "other")), note: `CN ${total(sum(period, "cn"))} · TDS ${total(sum(period, "tds"))}` },
        { label: "GST held by them", value: total(sum(period, "gst")) },
        { label: "Outstanding on bills", value: total(sum(period, "outstanding")), note: loose.length ? `Not against a bill: ${total(looseIn)}` : undefined },
      ]} />

      {st ? (
        <Stats items={[
          { label: "Unpaid as per Reliance", value: total(unpaidOf(of("owes")) + unpaidOf(of("missing"))),
            note: `${of("owes").length + of("missing").length} bills, going by their statement only` },
          { label: "They owe on bills in their statement", value: total(unpaidOf(of("owes"))),
            note: `${of("owes").length} bills · ${st.byStatus.map((x) => `${x.status.replace(/_/g, " ").toLowerCase()} ${total(x.amount)}`).join(" · ")}` },
          { label: "Our bills not in their statement", value: total(unpaidOf(of("missing"))),
            note: `${of("missing").length} bills, less our CNs on them · ${of("returned").length} more fully returned by CN` },
          { label: "Settled as per Reliance", value: `${of("settled").length} bills`, note: total(of("settled").reduce((t, x) => t + x.b.amount, 0)) },
          { label: "Tally balance (our books)", value: total(data.closing), note: `Their statement: bills ${st.from ? day(st.from) : "?"} to ${st.upTo ? day(st.upTo) : "?"}` },
        ]} />
      ) : null}
      {upload}

      <Card title="Bill-wise payments" action={filters}
        note="Every sales bill with what settled it, from Tally's bill allocations across all the party's ledgers">
        <form action={base} className="flex flex-wrap items-end gap-3 py-3 text-[13px]">
          <input type="hidden" name="tab" value="bills" />
          {full ? <input type="hidden" name="full" value="1" /> : null}
          {filter !== "all" ? <input type="hidden" name="bw" value={filter} /> : null}
          <label className="flex flex-col gap-1 text-[12px] text-tertiary-foreground">From
            <input type="date" name="from" defaultValue={fromDay ?? ""} className="h-8 rounded-md border border-border bg-background px-2 text-[13px] text-foreground" />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-tertiary-foreground">To
            <input type="date" name="to" defaultValue={to ?? ""} className="h-8 rounded-md border border-border bg-background px-2 text-[13px] text-foreground" />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-tertiary-foreground">Bill no.
            <input type="search" name="q" defaultValue={find} placeholder="18670" className="h-8 w-36 rounded-md border border-border bg-background px-2 text-[13px] text-foreground" />
          </label>
          <button type="submit" className="h-8 rounded-md border border-border px-3 text-[13px] text-foreground hover:bg-muted">Show</button>
          <Link href={keep({ from: "all", to: null, b: null })} scroll={false} className={cn("pb-1.5", from === "all" ? on : link)}>All years</Link>
          {current ? <Link href={keep({ from: null, to: null, b: null })} scroll={false} className={cn("pb-1.5", !from ? on : link)}>Current ledger (from {day(current)}) and older bills still open</Link> : null}
        </form>

        {rows.length ? (
          <Table head={head} right={numCols}>
            {rows.map((b) => {
              const k = keyOf(b);
              const isOpen = open === k;
              return (
                <BillLines key={k} b={b} open={isOpen} anyOther={anyOther} cols={head.length} stmt={theirs(b)}
                  href={keep({ b: isOpen ? null : k })} dateCell={dateCell} />
              );
            })}
            <tr className="font-medium">
              <td className={td} colSpan={4}>Total · {rows.length} bills</td>
              <td className={tdNum}>{money(sum(rows, "amount"))}</td>
              <td className={tdNum}>{money(sum(rows, "payment"))}</td><td className={td} />
              <td className={tdNum}>{money(sum(rows, "cn"))}</td><td className={td} />
              <td className={tdNum}>{money(sum(rows, "tds"))}</td><td className={td} />
              <td className={tdNum}>{money(sum(rows, "gst"))}</td><td className={td} />
              {anyOther ? <td className={tdNum}>{money(sum(rows, "other"))}</td> : null}
              <td className={tdNum}>{money(sum(rows, "outstanding"))}</td>
              {st ? <><td className={tdNum}>{money(theirSum("booked"))}</td><td className={tdNum}>{money(theirSum("unpaid"))}</td></> : null}
              <td className={td} />
            </tr>
          </Table>
        ) : <Empty>No bills here.</Empty>}
      </Card>

      <Card title="Not against any bill" note="Payments on account and their own references (negative: a debit to them). Not in the bills above.">
        {loose.length ? (
          <Table head={["Date", "Ledger", "Entry", "Voucher no.", "Reference", "What it is", "Amount"]} right={[6]}>
            {loose.map((l, i) => (
              <tr key={i}>
                <td className={`${td} whitespace-nowrap`}>{day(l.date)}</td>
                <td className={`${td} whitespace-nowrap text-foreground/70`}>{ledgerTag(l.ledger)}</td>
                <td className={td}>{l.type}</td>
                <td className={`${td} whitespace-nowrap font-mono text-[12px]`}>{l.number}</td>
                <td className={`${td} font-mono text-[12px]`}>{l.ref}</td>
                <td className={`${td} text-foreground/70`}>{WHY[l.why]}</td>
                <td className={tdNum}>{money(l.amount)}</td>
              </tr>
            ))}
            <tr className="font-medium">
              <td className={td} colSpan={6}>Total</td>
              <td className={tdNum}>{money(looseIn)}</td>
            </tr>
          </Table>
        ) : <Empty>Nothing in this period.</Empty>}
      </Card>

      <div className="space-y-1 text-[12px] text-tertiary-foreground">
        <p>
          Outstanding = Bill amt − (Payment received + CN amt + TDS amt + GST held{anyOther ? " + Other" : ""}). Payment received is what reached the bank;
          TDS cut in a receipt that pays several bills is shared between them by amount.
        </p>
        <p>
          Check against Tally (all years): balance before {data.bills[0] ? day(data.bills[0].date) : "the copy"} {total(data.broughtForward)} + outstanding and GST held on all
          bills {total(data.bills.reduce((t, b) => t + b.outstanding + b.gst, 0))} − not against a bill {total(data.loose.reduce((t, l) => t + l.amount, 0))} = Tally
          balance {total(data.closing)}{Math.abs(data.difference) < 0.005 ? ", matching to the paisa." : `, off by ${total(data.difference)}.`}
        </p>
        {data.unsureVouchers.length ? (
          <p>
            {data.unsureVouchers.length} voucher{data.unsureVouchers.length > 1 ? "s" : ""} could be split between bills more than one way (equal amounts):
            their bills are under Check in Tally.
          </p>
        ) : null}
      </div>
    </>
  );
  return full ? <VoucherSheet close={keep({ full: null })} prev={null} next={null} wide title={title}>{body}</VoucherSheet> : body;
}

function BillLines({ b, open, anyOther, cols, href, dateCell, stmt }: {
  b: BillRow; open: boolean; anyOther: boolean; cols: number; href: string; dateCell: (d: string | null) => React.ReactNode;
  /** what their statement says about the bill; null when there is no statement */
  stmt: ReturnType<typeof paidByThem> | null;
}) {
  return (
    <>
      <tr className={cn(open && "bg-muted/40")}>
        <td className={`${td} whitespace-nowrap`}>{day(b.date)}</td>
        <td className={`${td} whitespace-nowrap text-foreground/70`}>{ledgerTag(b.ledger)}</td>
        <td className={`${td} whitespace-nowrap font-mono text-[12px]`}>
          <Link href={href} scroll={false} className="underline-offset-4 hover:underline">{b.no}</Link>
        </td>
        <td className={`${td} text-foreground/70`}>{b.particulars}</td>
        <td className={tdNum}>{money(b.amount)}</td>
        <td className={tdNum}>{money(b.payment)}</td>{dateCell(b.dates.payment)}
        <td className={tdNum}>{money(b.cn)}</td>{dateCell(b.dates.cn)}
        <td className={tdNum}>{money(b.tds)}</td>{dateCell(b.dates.tds)}
        <td className={tdNum}>{money(b.gst)}</td>{dateCell(b.dates.gst)}
        {anyOther ? <td className={tdNum}>{money(b.other)}</td> : null}
        <td className={tdNum}>{money(b.outstanding) || "0.00"}</td>
        {stmt ? (
          <>
            <td className={tdNum}>{stmt.line?.booked != null ? money(stmt.line.booked) : ""}</td>
            <td className={tdNum} title={stmt.line?.gstHeld ? `of which GST held ${money(stmt.line.gstHeld)}` : undefined}>
              {stmt.state === "before" ? "" : money(stmt.unpaid) || "0.00"}
              {stmt.line?.status ? <span className="block text-[11px] text-foreground/70">{stmt.line.status.replace(/_/g, " ").toLowerCase()}</span> : null}
            </td>
          </>
        ) : null}
        <td className={`${td} whitespace-nowrap text-foreground/70`}>{stmt ? THEIR_STATUS[stmt.state] : STATUS[billStatus(b)]}{b.unsure ? " · check in Tally" : ""}</td>
      </tr>
      {open ? (
        <tr className="bg-muted/40">
          <td colSpan={cols} className="px-3 pb-3 pt-1">
            <table className="w-full text-[12px]">
              <thead>
                <tr className="text-left text-tertiary-foreground">
                  {["Date", "Entry", "Voucher no.", "Reference", "Goes to", "Amount", ""].map((h, i) => <th key={i} className={cn("py-1 pr-4 font-normal", i === 5 && "text-right")}>{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {b.entries.map((e, i) => (
                  <tr key={i}>
                    <td className="py-1 pr-4 whitespace-nowrap">{day(e.date)}</td>
                    <td className="py-1 pr-4">{e.type}</td>
                    <td className="py-1 pr-4 font-mono">{e.number}</td>
                    <td className="py-1 pr-4 font-mono">{e.ref}</td>
                    <td className="py-1 pr-4">{COLUMN[e.column]}</td>
                    <td className="py-1 pr-4 text-right tabular-nums">{money(e.amount)}</td>
                    <td className="py-1 text-tertiary-foreground">{e.matched ? "on account in Tally, set against the oldest bill" : e.sure ? "" : "check in Tally"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </td>
        </tr>
      ) : null}
    </>
  );
}
