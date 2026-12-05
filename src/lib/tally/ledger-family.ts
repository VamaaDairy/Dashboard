import "server-only";
import { one, query } from "@/lib/db";
import type { DistLedger } from "@/lib/distributor/ledger";

/**
 * A party's other ledgers in Tally: the same party kept under a new ledger each year, or split Fresh / Ghee
 * ("Avenue Supermarts Ltd (24-25)", "Avenue Supermarts Ltd 2025-26(Fresh)", "Avenue Supermarts Ltd 2025-26(Ghee)",
 * "Avenue Supermarts Ltd 2026-27"). Found in our copy of Tally: ledgers in the same group whose name is the same once the
 * year and the Fresh / Ghee part are taken off. Read only; nothing is changed in Tally or in the customer masters.
 */

/** The name without its year ("24-25", "2025-26", "2026-27") and its Fresh / Ghee part, for matching. */
export function ledgerBase(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(19|20)?\d{2}\s*-\s*(19|20)?\d{2}\b/g, " ")
    .replace(/\b(fresh|ghee)\b/g, " ")
    .replace(/[()[\]\-_.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** What sets a ledger apart from the others of its family: "2025-26 · Fresh", "24-25", or "No year in the name". */
export function ledgerTag(name: string): string {
  const year = /\b((?:19|20)?\d{2}\s*-\s*(?:19|20)?\d{2})\b/.exec(name)?.[1]?.replace(/\s+/g, "");
  const line = /\bfresh\b/i.test(name) ? "Fresh" : /\bghee\b/i.test(name) ? "Ghee" : null;
  return [year, line].filter(Boolean).join(" · ") || "No year in the name";
}

export interface FamilyLedger {
  name: string;
  /** what sets it apart: its year, Fresh / Ghee */
  tag: string;
  /** what it owes now in Tally (debit positive) */
  closing: number;
  first: string | null;
  last: string | null;
  entries: number;
}

/** The other ledgers of [name]'s party, the newest activity first; empty when it has none or isn't in the copy. */
export async function ledgerFamily(name: string): Promise<FamilyLedger[]> {
  const me = await one<{ parent: string | null }>(`select parent from tally_ledger where name = $1`, [name]);
  if (!me) return [];
  const base = ledgerBase(name);
  if (base.length < 4) return [];
  const same = await query<{ name: string; closing: string }>(
    `select name, closing from tally_ledger where name <> $1 and parent is not distinct from $2`,
    [name, me.parent],
  );
  const kin = same.filter((l) => ledgerBase(l.name) === base);
  if (!kin.length) return [];
  const spans = await query<{ ledger: string; first: string | null; last: string | null; n: number }>(
    `select e.ledger, to_char(min(v.date), 'YYYY-MM-DD') as first, to_char(max(v.date), 'YYYY-MM-DD') as last, count(*)::int as n
       from tally_voucher_entry e join tally_voucher v on v.id = e.voucher_id
      where e.ledger = any($1) group by e.ledger`,
    [kin.map((l) => l.name)],
  );
  const span = new Map(spans.map((s) => [s.ledger, s]));
  return kin
    .map((l) => ({
      name: l.name, tag: ledgerTag(l.name), closing: Number(l.closing),
      first: span.get(l.name)?.first ?? null, last: span.get(l.name)?.last ?? null, entries: span.get(l.name)?.n ?? 0,
    }))
    .sort((a, b) => (b.last ?? "").localeCompare(a.last ?? "") || a.name.localeCompare(b.name));
}

/** A name for matching a party to its security-deposit ledger: no "SD" / "S.D." / "Security Deposit", no year or
 * Fresh / Ghee, "Limited" as "Ltd" and "Private" as "Pvt". */
export function sdKey(name: string): string {
  return ledgerBase(
    name
      .toLowerCase()
      .replace(/security\s+deposit/g, " ")
      .replace(/(^|[\s(])s\.?\s?d\.?(?=[\s).]|$)/g, " "),
  )
    .replace(/\blimited\b/g, "ltd")
    .replace(/\bprivate\b/g, "pvt")
    .replace(/\s+/g, " ")
    .trim();
}

/** The groups a party's security deposit is kept in: what parties gave us, and what we gave them. */
const SD_GROUPS = ["Security Deposit Received", "Deposits (Asset)"];

export interface SecurityDeposit {
  /** what the deposits come to, always positive */
  amount: number;
  /** each SD ledger found: its name, and who holds the money */
  ledgers: Array<{ name: string; amount: number; heldBy: "Gaia" | "Party" }>;
}

/**
 * The party's security deposit in Tally, found by name among the SD ledgers. Kept apart: it is not money owed and is
 * never counted in the outstanding. Null when the party has none.
 */
export async function securityDeposit(partyLedgers: string[]): Promise<SecurityDeposit | null> {
  const keys = new Set(partyLedgers.map(sdKey).filter((k) => k.length >= 4));
  if (!keys.size) return null;
  const sd = await query<{ name: string; parent: string; closing: string }>(
    `select name, parent, closing from tally_ledger where parent = any($1)`,
    [SD_GROUPS],
  );
  const mine = sd.filter((l) => keys.has(sdKey(l.name)) && Math.abs(Number(l.closing)) >= 0.005);
  if (!mine.length) return null;
  // a deposit received is a credit (negative) in Tally: Gaia holds it; one we paid (Deposits (Asset)): the party holds it
  const ledgers = mine.map((l) => ({ name: l.name, amount: Math.abs(Number(l.closing)), heldBy: (l.parent === "Security Deposit Received" ? "Gaia" : "Party") as "Gaia" | "Party" }));
  return { amount: Math.round(ledgers.reduce((s, l) => s + l.amount, 0) * 100) / 100, ledgers };
}

/**
 * All of a party's ledgers as one: every entry of every ledger in date order (whichever ledger it is in), one running
 * balance from the opening of them all, each entry marked with its ledger. A ledger that couldn't be read is named in
 * [missing].
 */
export function combineLedgers(
  parts: Array<{ name: string; ledger: DistLedger | null }>,
): DistLedger & { missing: string[]; ledgers: string[] } {
  const got = parts.filter((p): p is { name: string; ledger: DistLedger } => !!p.ledger);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const opening = r2(got.reduce((t, p) => t + p.ledger.opening, 0));
  // date order across the ledgers; within a day, each ledger's own order (bills before the receipts that settle them)
  const all = got.flatMap((p, pi) => p.ledger.entries.map((e, i) => ({ e: { ...e, from: ledgerTag(p.name) }, pi, i })));
  all.sort((a, b) => a.e.date.localeCompare(b.e.date) || (a.e.voucher?.id ?? 0) - (b.e.voucher?.id ?? 0) || a.pi - b.pi || a.i - b.i);
  let bal = opening;
  const entries = all.map(({ e }) => ({ ...e, balance: (bal = r2(bal + e.debit - e.credit)) }));
  const first = got[0]?.ledger;
  return {
    ledger: parts.map((p) => p.name).join(" + "),
    months: first?.months ?? 0,
    from: got.map((p) => p.ledger.from).sort()[0] ?? "",
    to: got.map((p) => p.ledger.to).sort().at(-1) ?? "",
    opening,
    closing: r2(got.reduce((t, p) => t + p.ledger.closing, 0)),
    totals: { debit: r2(got.reduce((t, p) => t + p.ledger.totals.debit, 0)), credit: r2(got.reduce((t, p) => t + p.ledger.totals.credit, 0)) },
    entries,
    readAt: got.map((p) => p.ledger.readAt).sort()[0] ?? new Date().toISOString(),
    stale: got.some((p) => p.ledger.stale),
    ...(got.some((p) => p.ledger.partial) ? { partial: true } : {}),
    missing: parts.filter((p) => !p.ledger).map((p) => p.name),
    ledgers: parts.map((p) => p.name),
  };
}
