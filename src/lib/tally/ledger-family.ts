import "server-only";
import { one, query } from "@/lib/db";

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
