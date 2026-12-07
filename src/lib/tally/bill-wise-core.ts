/**
 * Bill-wise payments for one party, from the Tally copy: each sales bill with what was paid against it, the sales
 * returns / credit notes, TDS and the GST the party held back, and what is still missing - the "Payment Details"
 * sheet the accounts team keeps by hand (Bill Amt, Payment Received, CN Amt, TDS Amt, GST, Outstanding).
 *
 * The copy keeps every bill allocation (tally_voucher_bill) with its debit / credit side as Tally gives it (db/148;
 * bills copied before that have no side), and drops "On Account" parts, which have no name. With the side known, it is
 * used as it is. Without it, it is worked out from the voucher's own party lines, which do carry the side: an entry's
 * allocations, with their sides, add up to the entry.
 *   1. In a receipt, a "<bill> GST TAX HOLD" ref is money held back: always the debit side.
 *   2. Then a bill named twice in the voucher (the smaller line), or a ref of the party's own (not one of our bills).
 *   3. Else any lines that make it add up; when more than one choice adds up the voucher is marked "check in Tally".
 * What the allocations don't cover is on account. A bill no. Tally has twice on one date for the same amount (twice in one
 * receipt, or two sales returns) counts once; the second goes to "not against a bill" as a repeat. Bills that reuse a
 * plain number in another financial year ("163" in 2023-24 and in 2024-25) stay two bills. Nothing is dropped: every party line ends on a bill or in
 * "not against a bill", so bills due + not against a bill + the balance brought forward = Tally's balance, to the paisa.
 *
 * Pure (no database): the loader in bill-wise.ts reads the rows; db/bill-wise-selftest.ts checks this file.
 */

/** One line of a party ledger in a voucher (Tally's sign: negative = debit, as on a sale). */
export interface PartyLine { vid: string; line: number; ledger: string; amount: number; date: string; type: string; number: string | null }
/** One bill allocation as the copy keeps it: amount without its side, and the side when the copy has it (1 credit, -1 debit). */
export interface BillLine { vid: string; line: number; ledger: string; name: string; type: string | null; amount: number; side?: number | null }
/** A line of another ledger in the same voucher (the bank, TDS, the sales ledger...). */
export interface OtherLine { vid: string; line: number; ledger: string; amount: number }

export type Column = "bill" | "payment" | "cn" | "tds" | "gst" | "other";
/** One thing that happened to a bill, for its detail. Amount: what it takes off the bill (a credit is positive). */
export interface BillEntry { date: string; type: string; number: string | null; ref: string; column: Column; amount: number; ledger: string; sure: boolean;
  /** Tally kept it on account: set against the oldest open bill here (the bill had no bill line in Tally). */
  matched?: boolean }

export interface BillRow {
  /** The party ledger the bill is in, and its short tag ("2026-27", "2025-26 · Fresh"). */
  ledger: string;
  no: string;
  date: string;
  /** The sales ledger of the bill (Dahi Sales, Milk Sales...), as Tally's ledger view shows it. */
  particulars: string;
  type: string;
  amount: number;
  payment: number;
  cn: number;
  tds: number;
  /** GST the party is holding back on this bill ("<bill> GST TAX HOLD"), still not paid out. */
  gst: number;
  /** Anything else against the bill (a journal that isn't TDS, a debit note). */
  other: number;
  /** amount - (payment + cn + tds + gst + other): what is missing. Negative: paid more than the bill. */
  outstanding: number;
  /** The latest date of each column, as the sheet has one date per column. */
  dates: { payment: string | null; cn: string | null; tds: string | null; gst: string | null };
  entries: BillEntry[];
  /** A voucher on it could be read more than one way (identical amounts): check it in Tally. */
  unsure: boolean;
  /** Tally booked the sale without a bill line (it sits on account there). */
  plain?: boolean;
}

export interface LooseItem { date: string; type: string; number: string | null; ledger: string; ref: string | null; amount: number; why: "on account" | "their ref" | "hold without bill" | "not split" | "repeat" }

export interface BillWise {
  bills: BillRow[];
  /** Credits (+) and debits (-) on the party's ledgers not against any of our bills. */
  loose: LooseItem[];
  /** The balance before the first voucher in the copy (its bills are not in the copy). Debit (owed) is positive. */
  broughtForward: number;
  /** Tally's balance across the party's ledgers now. Debit (owed) is positive. */
  closing: number;
  /** broughtForward + bills due - loose - closing: zero when every rupee is accounted for. */
  difference: number;
  unsureVouchers: Array<{ date: string; type: string; number: string | null }>;
}

const cents = (x: number) => Math.round(x * 100);
const r2 = (x: number) => Math.round(x * 100) / 100;
/** "VD/26-27/19114 GST TAX HOLD", "VD/26-27/18904-GST TAX HOLD", "...-GST TAX  HOLD" -> the bill it is for. */
export const HOLD = /^(.*?)[\s-]*GST\s*TAX\s*HOLD\s*$/i;
const isTds = (ledger: string) => /\btds\b/i.test(ledger);

/** Which of [abs] (cents) add up to [f] exactly; null when none do. Exact (meet in the middle, or sums for long lists). */
export function flipsFor(abs: number[], f: number): Set<number> | null {
  const n = abs.length;
  if (f === 0) return new Set();
  if (n <= 36) {
    const h = n >> 1, a = abs.slice(0, h), b = abs.slice(h);
    const left = new Map<number, number>();
    for (let m = 0; m < 1 << a.length; m++) {
      let s = 0;
      for (let k = 0; k < a.length; k++) if (m & (1 << k)) s += a[k];
      if (s <= f && !left.has(s)) left.set(s, m);
    }
    for (let m = 0; m < 1 << b.length; m++) {
      let s = 0;
      for (let k = 0; k < b.length; k++) if (m & (1 << k)) s += b[k];
      const l = left.get(f - s);
      if (l === undefined) continue;
      const out = new Set<number>();
      for (let k = 0; k < a.length; k++) if (l & (1 << k)) out.add(k);
      for (let k = 0; k < b.length; k++) if (m & (1 << k)) out.add(h + k);
      return out;
    }
    return null;
  }
  const reach = new Map<number, [number, number] | null>([[0, null]]);
  for (let i = 0; i < n; i++) {
    for (const s of [...reach.keys()]) {
      const t = s + abs[i];
      if (t <= f && !reach.has(t)) reach.set(t, [s, i]);
    }
    if (reach.has(f)) break;
    if (reach.size > 3_000_000) return null;
  }
  if (!reach.has(f)) return null;
  const out = new Set<number>();
  for (let t = f; t !== 0;) {
    const [s, i] = reach.get(t)!;
    out.add(i);
    t = s;
  }
  return out;
}

/** How many choices of [abs] add up to [f]: 0, 1, or 2 (two or more). */
export function countFlips(abs: number[], f: number): number {
  const n = abs.length;
  if (n > 36) return 2;
  const h = n >> 1, a = abs.slice(0, h), b = abs.slice(h), left = new Map<number, number>();
  for (let m = 0; m < 1 << a.length; m++) {
    let s = 0;
    for (let k = 0; k < a.length; k++) if (m & (1 << k)) s += a[k];
    if (s <= f) left.set(s, Math.min(2, (left.get(s) ?? 0) + 1));
  }
  let c = 0;
  for (let m = 0; m < 1 << b.length; m++) {
    let s = 0;
    for (let k = 0; k < b.length; k++) if (m & (1 << k)) s += b[k];
    c += left.get(f - s) ?? 0;
    if (c > 1) return 2;
  }
  return c;
}

/** One party line and the allocations under it: each allocation's side (+1 credit, -1 debit), what is on account. */
export function solveGroup(grp: BillLine[], target: number, kind: string, ourBills: Set<string>): { signs: number[]; onAccount: number; sure: boolean } | null {
  const def = target >= 0 ? 1 : -1, t = Math.abs(target), abs = grp.map((b) => cents(b.amount));
  // Tally's own sides: what they don't cover is on account (on the line's side)
  if (grp.length && grp.every((b) => b.side === 1 || b.side === -1)) {
    const signs = grp.map((b) => b.side as number);
    const rest = target - abs.reduce((s, a, i) => s + signs[i] * a, 0);
    return rest * def < 0 ? null : { signs, onAccount: rest, sure: true };
  }
  const forced = new Set<number>();
  if (kind === "Receipt") grp.forEach((b, i) => { if (HOLD.test(b.name)) forced.add(i); });
  const rest = abs.map((a, i) => (forced.has(i) ? 0 : a));
  const s = rest.reduce((x, y) => x + y, 0), sf = [...forced].reduce((x, i) => x + abs[i], 0);
  const signsWith = (flip: Set<number>) => abs.map((_, i) => (forced.has(i) || flip.has(i) ? -def : def));
  const need = s - sf - t;
  // the allocations don't reach the line: the rest of it is on account
  if (need <= 0) return { signs: signsWith(new Set()), onAccount: def * -need, sure: true };
  if (need % 2 !== 0) return null;
  const f = need / 2;
  const byName = new Map<string, number[]>();
  grp.forEach((b, i) => byName.set(b.name.trim(), [...(byName.get(b.name.trim()) ?? []), i]));
  const likely: number[] = [];
  grp.forEach((b, i) => {
    if (forced.has(i)) return;
    const same = byName.get(b.name.trim())!;
    const smallerTwin = same.length > 1 && abs[i] < Math.max(...same.map((k) => abs[k]));
    const theirs = kind !== "Sales" && !ourBills.has(b.name.trim());
    if (smallerTwin || theirs) likely.push(i);
  });
  const tryIn = (idx: number[]) => {
    const fl = flipsFor(idx.map((i) => rest[i]), f);
    return fl ? new Set([...fl].map((k) => idx[k])) : null;
  };
  const fromLikely = likely.length ? tryIn(likely) : null;
  if (fromLikely) return { signs: signsWith(fromLikely), onAccount: 0, sure: true };
  const all = abs.map((_, i) => i).filter((i) => !forced.has(i));
  const any = tryIn(all);
  if (any) return { signs: signsWith(any), onAccount: 0, sure: countFlips(all.map((i) => rest[i]), f) === 1 };
  return null;
}

type Solved = Array<{ line: PartyLine; grp: BillLine[]; signs: number[]; onAccount: number; sure: boolean }>;

/** A voucher's party lines (in order) and its allocations (in order): each line takes the allocations that follow it. */
export function solveVoucher(lines: PartyLine[], bills: BillLine[], ourBills: (ledger: string) => Set<string>): Solved | null {
  const memo = new Map<string, Solved | null>();
  const go = (i: number, j: number): Solved | null => {
    if (i === lines.length) return j === bills.length ? [] : null;
    const key = `${i},${j}`;
    if (memo.has(key)) return memo.get(key)!;
    let res: Solved | null = null;
    const last = i === lines.length - 1;
    for (let k = last ? bills.length - j : 0; k <= bills.length - j && !res; k++) {
      const grp = bills.slice(j, j + k);
      if (grp.some((b) => b.ledger !== lines[i].ledger)) break;
      // a line whose own allocation is next takes it, rather than nothing
      if (k === 0 && !last && j < bills.length && cents(bills[j].amount) === cents(Math.abs(lines[i].amount))) continue;
      const g = solveGroup(grp, cents(lines[i].amount), lines[i].type, ourBills(lines[i].ledger));
      if (!g) continue;
      const rest = go(i + 1, j + k);
      if (rest) res = [{ line: lines[i], grp, ...g }, ...rest];
    }
    memo.set(key, res);
    return res;
  };
  return go(0, 0);
}

/**
 * When a voucher's bill lines can't be made to add up to its party lines (a part Tally keeps without a bill name, which
 * the copy doesn't have): every bill line still goes on its bill, on the side Tally gives it (else the line's own side,
 * a GST hold in a receipt the other way), each with the first party line of its ledger; what doesn't add up is left as
 * the difference. Marked unsure (check in Tally).
 */
export function roughSplit(lines: PartyLine[], bills: BillLine[]): Solved {
  const taken = new Set<number>();
  return lines.map((line) => {
    const grp = bills.filter((b, i) => !taken.has(i) && b.ledger === line.ledger && (taken.add(i), true));
    const def = line.amount >= 0 ? 1 : -1;
    const signs = grp.map((b) => (b.side === 1 || b.side === -1 ? b.side : line.type === "Receipt" && HOLD.test(b.name) ? -def : def));
    const onAccount = cents(line.amount) - grp.reduce((s, b, i) => s + signs[i] * cents(b.amount), 0);
    return { line, grp, signs, onAccount, sure: false };
  });
}

const COLUMN_OF_TYPE = (type: string): Column | null =>
  /^sales$/i.test(type) ? "bill" : /receipt/i.test(type) ? "payment" : /credit note|sales return/i.test(type) ? "cn" : null;

/**
 * Every bill of the party's ledgers [ledgers] with what settled it. [closings]: Tally's balance of each ledger now
 * (debit positive). [tag]: a ledger's short tag for the page.
 */
export function billWise(
  party: PartyLine[], allocations: BillLine[], others: OtherLine[], closings: Map<string, number>,
): BillWise {
  const byVoucher = new Map<string, { head: PartyLine; lines: PartyLine[]; bills: BillLine[] }>();
  for (const p of [...party].sort((a, b) => a.date.localeCompare(b.date) || a.vid.localeCompare(b.vid) || a.line - b.line)) {
    const v = byVoucher.get(p.vid) ?? { head: p, lines: [], bills: [] };
    v.lines.push(p);
    byVoucher.set(p.vid, v);
  }
  for (const b of [...allocations].sort((a, b) => a.vid.localeCompare(b.vid) || a.line - b.line)) byVoucher.get(b.vid)?.bills.push(b);
  const otherOf = new Map<string, OtherLine[]>();
  for (const o of others) otherOf.set(o.vid, [...(otherOf.get(o.vid) ?? []), o]);

  // our bills on each ledger: refs a sale allocates, and sales with no allocation (their own number)
  const ours = new Map<string, Set<string>>();
  const addOurs = (ledger: string, name: string) => (ours.get(ledger) ?? ours.set(ledger, new Set()).get(ledger)!).add(name.trim());
  for (const v of byVoucher.values()) {
    if (v.head.type !== "Sales") continue;
    if (v.bills.length) v.bills.forEach((b) => addOurs(b.ledger, b.name));
    else if (v.head.number) v.lines.forEach((l) => addOurs(l.ledger, v.head.number!));
  }

  type Alloc = { vid: string; date: string; type: string; number: string | null; ledger: string; ref: string; amount: number; sure: boolean; plain?: boolean };
  const allocs: Alloc[] = [];
  const loose: LooseItem[] = [];
  const unsureVouchers: BillWise["unsureVouchers"] = [];
  const unsureVids = new Set<string>();
  const looseVid = new Map<LooseItem, string>();
  for (const { head, lines, bills } of byVoucher.values()) {
    const at = { date: head.date, type: head.type, number: head.number };
    if (!bills.length) {
      for (const l of lines) {
        if (head.type === "Sales" && head.number) allocs.push({ vid: head.vid, ...at, ledger: l.ledger, ref: head.number, amount: l.amount, sure: true, plain: true });
        else { const it: LooseItem = { ...at, ledger: l.ledger, ref: null, amount: l.amount, why: "on account" }; loose.push(it); looseVid.set(it, head.vid); }
      }
      continue;
    }
    const solved = solveVoucher(lines, bills, (l) => ours.get(l) ?? new Set());
    // never drop a sale's bills: one that doesn't add up keeps them, with the difference shown apart. Other vouchers
    // (a credit note netting a hundred bills either way) can't be read without Tally's sides: left apart until the
    // copy has them (db/148)
    const sol = solved ?? (head.type === "Sales" || bills.every((b) => b.side === 1 || b.side === -1) ? roughSplit(lines, bills) : null);
    if (!sol) {
      for (const l of lines) loose.push({ ...at, ledger: l.ledger, ref: null, amount: l.amount, why: "not split" });
      if (!unsureVids.has(head.vid)) { unsureVids.add(head.vid); unsureVouchers.push(at); }
      continue;
    }
    for (const g of sol) {
      g.grp.forEach((b, i) => allocs.push({ vid: head.vid, ...at, ledger: b.ledger, ref: b.name, amount: g.signs[i] * b.amount, sure: g.sure }));
      if (g.onAccount) loose.push({ ...at, ledger: g.line.ledger, ref: null, amount: g.onAccount / 100, why: solved ? "on account" : "not split" });
      if (!g.sure && !unsureVids.has(head.vid)) { unsureVids.add(head.vid); unsureVouchers.push(at); }
    }
  }

  // the bills: a ref a sale debits, on its ledger, in its financial year (plain numbers start again each year)
  const fy = (d: string) => (Number(d.slice(5, 7)) >= 4 ? Number(d.slice(0, 4)) : Number(d.slice(0, 4)) - 1);
  const key = (ledger: string, no: string, date: string) => `${ledger}|${no.trim()}|${fy(date)}`;
  // a line Tally has twice on one bill and date, for the same amount and kind: counted once
  const seen = new Set<string>();
  const repeat = (row: BillRow, a: Alloc) => {
    const k = `${row.ledger}|${row.no}|${row.date}|${a.date}|${a.type}|${a.ref.trim()}|${cents(a.amount)}`;
    if (!seen.has(k)) { seen.add(k); return false; }
    loose.push({ date: a.date, type: a.type, number: a.number, ledger: a.ledger, ref: a.ref, amount: a.amount, why: "repeat" });
    return true;
  };
  const rows = new Map<string, BillRow>();
  const particulars = (vid: string) =>
    (otherOf.get(vid) ?? []).sort((a, b) => a.line - b.line).find((o) => /sale/i.test(o.ledger) && !/gst|cgst|sgst|igst|round/i.test(o.ledger))?.ledger ?? "";
  for (const a of allocs) {
    if (a.type !== "Sales") continue;
    const k = key(a.ledger, a.ref, a.date);
    const row = rows.get(k) ?? {
      ledger: a.ledger, no: a.ref.trim(), date: a.date, particulars: particulars(a.vid), type: "Sales",
      amount: 0, payment: 0, cn: 0, tds: 0, gst: 0, other: 0, outstanding: 0,
      dates: { payment: null, cn: null, tds: null, gst: null }, entries: [], unsure: false,
    };
    if (repeat(row, a)) continue;
    row.amount = r2(row.amount - a.amount);
    if (a.date < row.date) row.date = a.date;
    row.entries.push({ date: a.date, type: a.type, number: a.number, ref: a.ref, column: "bill", amount: r2(-a.amount), ledger: a.ledger, sure: a.sure });
    if (!a.sure) row.unsure = true;
    if (a.plain) row.plain = true;
    rows.set(k, row);
  }
  // the bill a ref is for: that number on the same ledger (of several, one a year: the latest dated on or before the
  // entry, else the first); else on another of the party's ledgers, when only one bill has the number and it is
  // dated on or before the entry (a 2023 receipt is never for a 2026 bill that reuses the number)
  const byNo = new Map<string, BillRow[]>();
  for (const r of rows.values()) byNo.set(r.no, [...(byNo.get(r.no) ?? []), r]);
  const billFor = (ledger: string, no: string, date: string): BillRow | null => {
    const all = byNo.get(no) ?? [];
    const mine = all.filter((r) => r.ledger === ledger).sort((x, y) => x.date.localeCompare(y.date));
    if (mine.length) return mine.filter((r) => r.date <= date).at(-1) ?? mine[0];
    return all.length === 1 && all[0].date <= date ? all[0] : null;
  };

  // TDS cut inside a receipt goes with its bills, by what each bill got
  const tdsIn = (vid: string) => -(otherOf.get(vid) ?? []).filter((o) => isTds(o.ledger)).reduce((s, o) => s + o.amount, 0);
  const receiptCredit = new Map<string, number>();
  for (const a of allocs) if (a.type === "Receipt" && a.amount > 0) receiptCredit.set(a.vid, (receiptCredit.get(a.vid) ?? 0) + a.amount);

  const put = (row: BillRow, a: Alloc, column: Exclude<Column, "bill">, amount: number) => {
    if (!amount) return;
    row[column] = r2(row[column] + amount);
    if (column !== "other") {
      const d = row.dates[column];
      if (!d || a.date > d) row.dates[column] = a.date;
    }
    row.entries.push({ date: a.date, type: a.type, number: a.number, ref: a.ref, column, amount: r2(amount), ledger: a.ledger, sure: a.sure });
    if (!a.sure) row.unsure = true;
  };
  for (const a of allocs) {
    if (a.type === "Sales") continue;
    const hold = HOLD.exec(a.ref);
    const no = (hold ? hold[1] : a.ref).trim();
    const row = billFor(a.ledger, no, a.date);
    if (!row) {
      loose.push({ date: a.date, type: a.type, number: a.number, ledger: a.ledger, ref: a.ref, amount: a.amount, why: hold ? "hold without bill" : "their ref" });
      continue;
    }
    if (repeat(row, a)) continue;
    const column = COLUMN_OF_TYPE(a.type);
    if (column === "payment") {
      const tds = a.amount > 0 && tdsIn(a.vid) ? r2((tdsIn(a.vid) * a.amount) / receiptCredit.get(a.vid)!) : 0;
      // what reached the bank for this bill (a hold taken back is a debit here, paid out later a credit)
      put(row, a, "payment", a.amount - tds);
      put(row, a, "tds", tds);
      if (hold) put(row, a, "gst", -a.amount);
    } else if (column === "cn") put(row, a, "cn", a.amount);
    else if (a.type === "Journal" && (otherOf.get(a.vid) ?? []).some((o) => isTds(o.ledger))) put(row, a, "tds", a.amount);
    else put(row, a, "other", a.amount);
  }

  // sales Tally booked without a bill line sit on account there, and so do the receipts that paid them: each credit on
  // account settles the oldest open such bills of its ledger dated up to it (oldest bill first), the rest stays apart
  const openOf = (r: BillRow) => r2(r.amount - r.payment - r.cn - r.tds - r.gst - r.other);
  const plainOf = new Map<string, BillRow[]>();
  for (const r of rows.values()) if (r.plain) plainOf.set(r.ledger, [...(plainOf.get(r.ledger) ?? []), r]);
  for (const list of plainOf.values()) list.sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no, undefined, { numeric: true }));
  const credits = loose.filter((l) => l.why === "on account" && l.amount > 0 && plainOf.has(l.ledger)).sort((a, b) => a.date.localeCompare(b.date));
  for (const c of credits) {
    const vid = looseVid.get(c) ?? "";
    const tdsVoucher = c.type === "Journal" && (otherOf.get(vid) ?? []).some((o) => isTds(o.ledger));
    const kind = COLUMN_OF_TYPE(c.type);
    const column: Exclude<Column, "bill"> = tdsVoucher ? "tds" : kind === "payment" ? "payment" : kind === "cn" ? "cn" : "other";
    let left = cents(c.amount);
    for (const r of plainOf.get(c.ledger)!) {
      if (left <= 0 || r.date > c.date) break;
      const open = cents(openOf(r));
      if (open <= 0) continue;
      const take = Math.min(open, left);
      put(r, { vid, date: c.date, type: c.type, number: c.number, ledger: c.ledger, ref: "", amount: take / 100, sure: true }, column, take / 100);
      r.entries[r.entries.length - 1].matched = true;
      left -= take;
    }
    c.amount = left / 100;
  }
  const used = new Set(credits.filter((c) => cents(c.amount) === 0));
  for (let i = loose.length - 1; i >= 0; i--) if (used.has(loose[i])) loose.splice(i, 1);

  const bills = [...rows.values()].map((r) => ({
    ...r,
    outstanding: r2(r.amount - r.payment - r.cn - r.tds - r.gst - r.other),
    entries: r.entries.sort((a, b) => a.date.localeCompare(b.date)),
  })).sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no, undefined, { numeric: true }));

  // the balance before the copy's first voucher: Tally's balance now plus every line since (lines: debit negative)
  const closing = r2([...closings.values()].reduce((s, c) => s + c, 0));
  const broughtForward = r2(closing + party.reduce((s, p) => s + p.amount, 0));
  const due = bills.reduce((s, b) => s + b.outstanding + b.gst, 0);
  const looseSum = loose.reduce((s, l) => s + l.amount, 0);
  const difference = r2(broughtForward + due - looseSum - closing);
  loose.sort((a, b) => a.date.localeCompare(b.date));
  return { bills, loose, broughtForward, closing, difference, unsureVouchers };
}

export type BillStatus = "settled" | "short" | "over" | "unpaid";
/** Where a bill stands; a rupee either way counts as settled (round off). */
export function billStatus(b: Pick<BillRow, "outstanding" | "payment" | "cn">): BillStatus {
  if (Math.abs(b.outstanding) < 1) return "settled";
  if (b.outstanding < 0) return "over";
  return b.payment > 0 || b.cn > 0 ? "short" : "unpaid";
}
