import "server-only";
import { one, query } from "@/lib/db";
import { fetchLedgerVouchers, getTree } from "@/lib/outstandings/tally";
import { asPartyVoucher, partyVouchers, type TallyVoucher, type VoucherBill, type VoucherDetails, type VoucherItem } from "@/lib/tally/vouchers";
import { syncStatus } from "@/lib/tally/sync";

/**
 * A customer's account as Tally keeps it (the profile's Ledger tab, the Gaia Distributors app): what it owes now, and
 * every bill, receipt, credit note and journal in the period with the running balance and the voucher itself. By the
 * Tally name in the Customer Master.
 *
 * Read from our copy of Tally (src/lib/tally/sync.ts), which follows Tally within a minute and stays readable while
 * Tally is closed. Until the copy reaches back to the start of the period (its first fill), it is read from Tally
 * directly instead: one request at a time, a ledger once read kept 15 minutes, the last copy shown when Tally is off.
 */

export interface LedgerEntry {
  /** yyyy-mm-dd */
  date: string;
  /** Tally's voucher type: Sales, Receipt, Credit Note, Journal… */
  type: string;
  /** the other side of the entry (Milk Sales, the bank, Discount…) */
  particulars: string;
  /** what it added to the account (a bill) */
  debit: number;
  /** what it took off (a payment, a credit note) */
  credit: number;
  /** what is owed after this entry (positive: owed to Gaia) */
  balance: number;
  /** the voucher itself as Tally holds it (number, items, tax and other ledger lines, bills set against) */
  voucher?: TallyVoucher;
  /** in a party's ledgers put together: which of its Tally ledgers this entry is in ("2025-26 · Fresh") */
  from?: string;
}

export interface DistLedger {
  ledger: string;
  months: number;
  from: string;
  to: string;
  opening: number;
  closing: number;
  totals: { debit: number; credit: number };
  entries: LedgerEntry[];
  /** when it was read from Tally (the copy: when it was last in step with Tally) */
  readAt: string;
  /** Tally couldn't be reached: this is the last copy */
  stale: boolean;
  /** all time while our copy of Tally is still being filled: it starts at [from], not at the start of the books */
  partial?: boolean;
}

/** The periods a ledger can be read for, in months; 0 is all time (from the start of the books). */
export const LEDGER_MONTHS = [1, 3, 6, 12, 0] as const;
const KEEP_MS = 15 * 60_000;
const r2 = (n: number) => Math.round(n * 100) / 100;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** "5-Nov-26" (Tally's report) -> "2026-11-05"; anything else as it came. */
function isoOf(d: string): string {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{2,4})$/.exec(d.trim());
  const mi = m ? MONTHS.indexOf(m[2]) : -1;
  if (!m || mi < 0) return d;
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  return `${y}-${String(mi + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

// one Tally read at a time, whoever asks
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

async function readFromTally(ledger: string, months: number): Promise<Omit<DistLedger, "readAt" | "stale">> {
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth() - (months - 1), 1);
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const [tree, vouchers, full] = await inTurn(async () => [
    await getTree(),
    await fetchLedgerVouchers(ledger, from, to),
    // the vouchers themselves; the ledger still shows without them if this read fails
    await partyVouchers(ledger, from, to).catch((e) => { console.error("ledger vouchers", ledger, e instanceof Error ? e.message : e); return [] as TallyVoucher[]; }),
  ] as const);
  const l = tree.ledgers.find((x) => x.name === ledger);
  if (!l) throw new Error(`No ledger called "${ledger}" under Sundry Debtors in Tally.`);
  const closing = r2(l.balance);
  // Tally: a debit is negative
  const moves = vouchers.map((v) => ({
    date: isoOf(v.date), type: v.voucherType || "Entry", particulars: v.narration,
    debit: v.amount < 0 ? r2(-v.amount) : 0, credit: v.amount > 0 ? r2(v.amount) : 0,
  }));
  const debit = r2(moves.reduce((s, m) => s + m.debit, 0)), credit = r2(moves.reduce((s, m) => s + m.credit, 0));
  // the period ends today, so the opening is today's balance less what the period added
  const opening = r2(closing - (debit - credit));
  let bal = opening;
  // each line's voucher: same date and the same amount on the party's side, taken in Tally's order
  const pool = [...full];
  const voucherOf = (m: (typeof moves)[number]) => {
    const amount = m.debit ? m.debit : -m.credit;
    const i = pool.findIndex((v) => v.date === m.date && Math.abs(v.partyAmount - amount) < 0.01);
    return i < 0 ? undefined : pool.splice(i, 1)[0];
  };
  const entries = moves.map((m) => ({ ...m, balance: (bal = r2(bal + m.debit - m.credit)), voucher: voucherOf(m) }));
  return { ledger, months, from: ymd(from), to: ymd(to), opening, closing, totals: { debit, credit }, entries };
}

/** The ledger from our copy of Tally, or null when the copy doesn't have it (yet) for the whole period. */
async function fromCopy(ledger: string, months: number): Promise<DistLedger | null> {
  const now = new Date();
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const [st, led] = await Promise.all([
    syncStatus(),
    one<{ closing: string }>(`select closing from tally_ledger where name = $1`, [ledger]),
  ]);
  // the copy holds every voucher from here on: what it has ever been filled back to, or the re-fill's reach
  const held = [st.filledFrom, st.copiedFrom].filter((x): x is string => !!x).sort()[0] ?? null;
  if (!st.lastOk || !led || !held) return null;
  // all time: from the start of the books, or from as far back as the copy reaches while it is still filling
  const allTime = months === 0;
  const books = st.booksFrom ?? "2023-04-01";
  const from = allTime ? new Date(`${held > books ? held : books}T00:00:00`) : new Date(now.getFullYear(), now.getMonth() - (months - 1), 1);
  if (!allTime && held > ymd(from)) return null;
  // every voucher on this ledger from the start of the period (later-dated ones too, so the opening comes out right)
  const vs = await query<{ id: string; date: string; type: string; number: string | null; narration: string | null; reference: string | null; details: VoucherDetails | null }>(
    `select v.id, to_char(v.date, 'YYYY-MM-DD') as date, v.type, v.number, v.narration, v.reference, v.details
       from tally_voucher v
      where v.date >= $2 and exists (select 1 from tally_voucher_entry e where e.voucher_id = v.id and e.ledger = $1)
      order by v.date, v.id`,
    [ledger, ymd(from)],
  );
  const ids = vs.map((v) => v.id);
  const [entries, items, bills] = await Promise.all([
    query<{ voucher_id: string; ledger: string; amount: string }>(`select voucher_id, ledger, amount from tally_voucher_entry where voucher_id = any($1::bigint[]) order by voucher_id, line`, [ids]),
    query<{ voucher_id: string; item: string; qty: string | null; rate: string | null; discount: string; amount: string; batch: string | null; hsn: string | null; godown: string | null }>(
      `select voucher_id, item, qty, rate, discount, amount, batch, hsn, godown from tally_voucher_item where voucher_id = any($1::bigint[]) order by voucher_id, line`, [ids]),
    query<{ voucher_id: string; ledger: string; name: string; type: string | null; amount: string }>(
      `select voucher_id, ledger, name, type, amount from tally_voucher_bill where voucher_id = any($1::bigint[]) order by voucher_id, line`, [ids]),
  ]);
  const group = <T extends { voucher_id: string }>(xs: T[]) => { const m = new Map<string, T[]>(); for (const x of xs) m.set(x.voucher_id, [...(m.get(x.voucher_id) ?? []), x]); return m; };
  const eOf = group(entries), iOf = group(items), bOf = group(bills);
  const vouchers = vs.map((v) => {
    const own = (eOf.get(v.id) ?? []).map((e) => ({
      ledger: e.ledger, amount: Number(e.amount),
      bills: (bOf.get(v.id) ?? []).filter((b) => b.ledger === e.ledger).map((b): VoucherBill => ({ name: b.name, type: b.type ?? "", amount: Number(b.amount) })),
    }));
    // bills sit on their ledger line; give each line its own once
    const seen = new Set<string>();
    for (const e of own) { if (seen.has(e.ledger)) e.bills = []; seen.add(e.ledger); }
    return asPartyVoucher({
      id: Number(v.id), date: v.date, type: v.type, number: v.number ?? "", narration: v.narration ?? "", reference: v.reference ?? "",
      entries: own,
      details: v.details,
      items: (iOf.get(v.id) ?? []).map((i): VoucherItem => ({ name: i.item, qty: i.qty ?? "", rate: i.rate ?? "", discount: Number(i.discount), amount: Number(i.amount), batch: i.batch, hsn: i.hsn, godown: i.godown })),
    }, ledger);
  });
  const closing = r2(Number(led.closing));
  const later = vouchers.filter((v) => v.date > ymd(to)).reduce((s, v) => s + v.partyAmount, 0);
  const inPeriod = vouchers.filter((v) => v.date <= ymd(to));
  const moves = inPeriod.map((v) => ({
    date: v.date, type: v.type,
    // the other side, as Tally's ledger prints it: the biggest other line
    particulars: [...v.lines].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))[0]?.ledger ?? "",
    debit: v.partyAmount > 0 ? r2(v.partyAmount) : 0, credit: v.partyAmount < 0 ? r2(-v.partyAmount) : 0, voucher: v,
  }));
  const debit = r2(moves.reduce((a, x) => a + x.debit, 0)), credit = r2(moves.reduce((a, x) => a + x.credit, 0));
  const atEnd = r2(closing - later);
  const opening = r2(atEnd - (debit - credit));
  let bal = opening;
  return {
    ledger, months, from: ymd(from), to: ymd(to), opening, closing: atEnd, totals: { debit, credit },
    entries: moves.map((x) => ({ ...x, balance: (bal = r2(bal + x.debit - x.credit)) })),
    readAt: new Date(st.lastOk).toISOString(),
    // Tally has been unreachable since the copy last caught up
    stale: !!st.lastErrorAt && new Date(st.lastErrorAt) > new Date(st.lastOk) && Date.now() - new Date(st.lastOk).getTime() > 3 * 60_000,
    ...(allTime && held > books ? { partial: true } : {}),
  };
}

/** The ledger of [ledger] for the last [months] months (this month counts as one): from our copy of Tally, else Tally. */
export async function distLedger(ledger: string, months: number): Promise<DistLedger | null> {
  const m = (LEDGER_MONTHS as readonly number[]).includes(months) ? months : 3;
  const copy = await fromCopy(ledger, m).catch((e) => { console.error("ledger copy", ledger, e instanceof Error ? e.message : e); return null; });
  if (copy) return copy;
  // all time is only ever read from the copy: asking Tally for years of a ledger at once is too heavy for it
  if (m === 0) return null;
  const kept = await one<{ data: DistLedger; read_at: Date }>(`select data, read_at from tally_ledger_cache where ledger = $1 and months = $2`, [ledger, m]);
  if (kept && Date.now() - new Date(kept.read_at).getTime() < KEEP_MS) return { ...kept.data, stale: false };
  try {
    const fresh = await readFromTally(ledger, m);
    const data: DistLedger = { ...fresh, readAt: new Date().toISOString(), stale: false };
    await query(
      `insert into tally_ledger_cache (ledger, months, data, read_at) values ($1, $2, $3, now())
       on conflict (ledger, months) do update set data = excluded.data, read_at = excluded.read_at`,
      [ledger, m, JSON.stringify(data)],
    );
    return data;
  } catch (e) {
    console.error("distributor ledger", ledger, e instanceof Error ? e.message : e);
    return kept ? { ...kept.data, stale: true } : null;
  }
}
