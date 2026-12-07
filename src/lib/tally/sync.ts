import "server-only";
import type { PoolClient } from "pg";
import { one, pool, tx } from "@/lib/db";
import { TALLY_COMPANY, attrName, chunks, collection, num, post, tag } from "@/lib/outstandings/tally";
import { fetchVoucherIds, fetchVouchers, type RawVoucher } from "./vouchers";
import { BILLING_FETCH, ledgerBilling } from "./ledger-billing";
import { matchReturnsInTally } from "@/lib/cn/sales-return";

/**
 * Keeps our copy of Tally (migration 133: tally_group, tally_ledger, tally_voucher and its lines) in step with Tally,
 * so ledgers and vouchers show even while Tally is closed. Run every minute (src/instrumentation.ts); one run at a
 * time across every Dashboard process (a Postgres advisory lock). Only ever reads from Tally.
 *
 * Tally is never asked for the whole books at once: one request walks every voucher it holds (some 200,000) and hangs
 * it. Every request covers a short stretch of dates (a week, a month, the last two months). Each run:
 *  1. asks Tally for the company's change counters (AltVchId, AltMstId): one tiny request. Tally closed: nothing else.
 *  2. vouchers changed: copies the vouchers of the last two months altered since the last copy (about 2 s), and checks
 *     those months for deleted vouchers (about 10 s). Voucher alter ids and the counter share one scale.
 *  3. masters changed, or vouchers changed (balances move), or 15 minutes passed: copies every group and ledger.
 *  4. the first copy: one week (about 15 s, 1,000 vouchers), from today back to the start of the books.
 *  5. one older month (already copied) checked for edits and deletions, round the books: an edit to an old voucher
 *     shows within the round (about 45 minutes for 3.5 years), anything in the last two months within a minute.
 */

const LOCK = 7_310_002;
const RUN_MS = 45_000;
const REQ_MS = 120_000;
const MASTERS_EVERY_MS = 15 * 60_000;
const FAR = new Date(2099, 11, 31);

export interface SyncRun { ran: boolean; skipped?: "busy" | "tally-off"; changed?: number; deleted?: number; masters?: number; backfilled?: number; backfillTo?: string | null; error?: string; ms: number }

interface State { altVchId: number; altMstId: number; booksFrom: Date | null }

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const dateOf = (s: string | Date) => (s instanceof Date ? new Date(s.getFullYear(), s.getMonth(), s.getDate()) : new Date(`${s.slice(0, 10)}T00:00:00`));
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const monthStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);
const monthEnd = (d: Date) => new Date(d.getFullYear(), d.getMonth() + 1, 0);

/** The open company's change counters: they grow whenever a voucher / a master is created, altered or deleted. */
async function companyState(): Promise<State> {
  const body = await post(collection("GaiaCo", "Company", ["Name", "AltVchId", "AltMstId", "BooksFrom"]), 20_000, 1);
  const cos = chunks(body, "COMPANY");
  const co = cos.find((c) => attrName(c) === TALLY_COMPANY) ?? (cos.length === 1 ? cos[0] : undefined);
  if (!co) throw new Error(`"${TALLY_COMPANY}" is not open in Tally.`);
  const books = tag(co, "BOOKSFROM");
  return {
    altVchId: num(tag(co, "ALTVCHID")),
    altMstId: num(tag(co, "ALTMSTID")),
    booksFrom: /^\d{8}$/.test(books) ? new Date(Number(books.slice(0, 4)), Number(books.slice(4, 6)) - 1, Number(books.slice(6, 8))) : null,
  };
}

/** Every group and ledger with its balances. Returns how many ledgers. */
async function syncMasters(): Promise<number> {
  const gBody = await post(collection("GaiaGroups", "Group", ["Name", "Parent", "ClosingBalance"]), 120_000, 1);
  const lBody = await post(collection("GaiaLedgers", "Ledger", ["Name", "Parent", "OpeningBalance", "ClosingBalance", "Email", "LedgerPhone", "PartyGSTIN", "LedGSTRegDetails.GSTIN", ...BILLING_FETCH]), 300_000, 1);
  const groups = chunks(gBody, "GROUP").map((c) => ({ name: attrName(c), parent: tag(c, "PARENT") || null, closing: -num(tag(c, "CLOSINGBALANCE")) })).filter((g) => g.name);
  const ledgers = chunks(lBody, "LEDGER").map((c) => ({
    name: attrName(c), parent: tag(c, "PARENT") || null,
    opening: -num(tag(c, "OPENINGBALANCE")), closing: -num(tag(c, "CLOSINGBALANCE")),
    gstin: (tag(c, "PARTYGSTIN") || tag(c, "GSTIN")).toUpperCase() || null, phone: tag(c, "LEDGERPHONE") || null, email: tag(c, "EMAIL") || null,
    ...ledgerBilling(c),
  })).filter((l) => l.name);
  // a reply with nothing in it is Tally closing mid-run, not every ledger deleted
  if (!groups.length || !ledgers.length) throw new Error("Tally returned no groups or ledgers.");
  const uniq = <T extends { name: string }>(xs: T[]) => [...new Map(xs.map((x) => [x.name, x])).values()];
  await tx(async (c) => {
    await c.query(
      `insert into tally_group (name, parent, closing, synced_at)
       select name, parent, closing, now() from jsonb_to_recordset($1::jsonb) as x(name text, parent text, closing numeric)
       on conflict (name) do update set parent = excluded.parent, closing = excluded.closing, synced_at = now()`,
      [JSON.stringify(uniq(groups))],
    );
    await c.query(`delete from tally_group where synced_at < now() - interval '1 second' and name <> all($1::text[])`, [groups.map((g) => g.name)]);
    await c.query(
      `insert into tally_ledger (name, parent, opening, closing, gstin, phone, email,
                                 mailing_name, address, state, pincode, country, pan, contact, mobile, gst_type, credit_limit, credit_days, synced_at)
       select name, parent, opening, closing, gstin, phone, email,
              "mailingName", address, state, pincode, country, pan, contact, mobile, "gstType", "creditLimit", "creditDays", now()
         from jsonb_to_recordset($1::jsonb) as x(name text, parent text, opening numeric, closing numeric, gstin text, phone text, email text,
              "mailingName" text, address text, state text, pincode text, country text, pan text, contact text, mobile text, "gstType" text,
              "creditLimit" numeric, "creditDays" text)
       on conflict (name) do update set parent = excluded.parent, opening = excluded.opening, closing = excluded.closing,
         gstin = excluded.gstin, phone = excluded.phone, email = excluded.email,
         mailing_name = excluded.mailing_name, address = excluded.address, state = excluded.state, pincode = excluded.pincode,
         country = excluded.country, pan = excluded.pan, contact = excluded.contact, mobile = excluded.mobile, gst_type = excluded.gst_type,
         credit_limit = excluded.credit_limit, credit_days = excluded.credit_days, synced_at = now()`,
      [JSON.stringify(uniq(ledgers))],
    );
    await c.query(`delete from tally_ledger where name <> all($1::text[])`, [ledgers.map((l) => l.name)]);
  });
  return ledgers.length;
}

/** Writes vouchers (newer versions only), replacing their lines; drops the ones Tally has cancelled or made optional. */
export async function saveVouchers(c: PoolClient, vs: RawVoucher[]): Promise<void> {
  const gone = vs.filter((v) => v.void).map((v) => v.id);
  if (gone.length) await c.query(`delete from tally_voucher where id = any($1::bigint[])`, [gone]);
  const keep = vs.filter((v) => !v.void);
  for (let i = 0; i < keep.length; i += 500) {
    const part = keep.slice(i, i + 500);
    const { rows } = await c.query<{ id: string }>(
      `insert into tally_voucher (id, guid, alter_id, date, type, number, narration, reference, details, synced_at)
       select id, guid, alter_id, date, type, number, narration, reference, details, now()
         from jsonb_to_recordset($1::jsonb) as x(id bigint, guid text, alter_id bigint, date date, type text, number text, narration text, reference text, details jsonb)
       on conflict (id) do update set guid = excluded.guid, alter_id = excluded.alter_id, date = excluded.date, type = excluded.type,
         number = excluded.number, narration = excluded.narration, reference = excluded.reference, details = excluded.details, synced_at = now()
         where tally_voucher.alter_id <= excluded.alter_id
       returning id`,
      [JSON.stringify(part.map((v) => ({ id: v.id, guid: v.guid, alter_id: v.alterId, date: v.date, type: v.type, number: v.number || null, narration: v.narration || null, reference: v.reference || null, details: v.details })))],
    );
    const written = new Set(rows.map((r) => Number(r.id)));
    const fresh = part.filter((v) => written.has(v.id));
    if (!fresh.length) continue;
    const ids = fresh.map((v) => v.id);
    await c.query(`delete from tally_voucher_entry where voucher_id = any($1::bigint[])`, [ids]);
    await c.query(`delete from tally_voucher_item where voucher_id = any($1::bigint[])`, [ids]);
    await c.query(`delete from tally_voucher_bill where voucher_id = any($1::bigint[])`, [ids]);
    const entries = fresh.flatMap((v) => v.entries.map((e, line) => ({ voucher_id: v.id, line, ledger: e.ledger, amount: e.amount })));
    const items = fresh.flatMap((v) => v.items.map((it, line) => ({ voucher_id: v.id, line, item: it.name, qty: it.qty || null, rate: it.rate || null, discount: it.discount, amount: it.amount, batch: it.batch, hsn: it.hsn ?? null, godown: it.godown ?? null })));
    const bills = fresh.flatMap((v) => v.entries.flatMap((e) => e.bills.map((b) => ({ ledger: e.ledger, ...b }))).map((b, line) => ({ voucher_id: v.id, line, ledger: b.ledger, name: b.name, type: b.type || null, amount: b.amount, side: b.side ?? null })));
    if (entries.length) await c.query(
      `insert into tally_voucher_entry (voucher_id, line, ledger, amount)
       select voucher_id, line, ledger, amount from jsonb_to_recordset($1::jsonb) as x(voucher_id bigint, line int, ledger text, amount numeric)`,
      [JSON.stringify(entries)],
    );
    if (items.length) await c.query(
      `insert into tally_voucher_item (voucher_id, line, item, qty, rate, discount, amount, batch, hsn, godown)
       select voucher_id, line, item, qty, rate, discount, amount, batch, hsn, godown
         from jsonb_to_recordset($1::jsonb) as x(voucher_id bigint, line int, item text, qty text, rate text, discount numeric, amount numeric, batch text, hsn text, godown text)`,
      [JSON.stringify(items)],
    );
    if (bills.length) await c.query(
      `insert into tally_voucher_bill (voucher_id, line, ledger, name, type, amount, side)
       select voucher_id, line, ledger, name, type, amount, side from jsonb_to_recordset($1::jsonb) as x(voucher_id bigint, line int, ledger text, name text, type text, amount numeric, side smallint)`,
      [JSON.stringify(bills)],
    );
  }
}

/**
 * Drops the copy's vouchers dated [from, to] that Tally no longer has. Refuses a wipe-out (an empty answer, or more
 * than half of a month with over 25 vouchers): that is Tally answering for the wrong period, not someone deleting a month.
 */
async function dropDeleted(from: Date, to: Date): Promise<number> {
  const ids = await fetchVoucherIds(from, to);
  const have = await one<{ n: number; gone: number }>(
    `select count(*)::int as n, count(*) filter (where id <> all($3::bigint[]))::int as gone from tally_voucher where date between $1 and $2`,
    [ymd(from), ymd(to), ids],
  );
  if (!have?.gone) return 0;
  // an empty answer for a month we hold is Tally not serving the books right then, not every voucher deleted
  if (!ids.length) throw new Error(`Tally listed no vouchers for ${ymd(from)} to ${ymd(to)} but the copy has ${have.n}; not deleting.`);
  if (have.gone > 25 && have.gone > have.n / 2) throw new Error(`Tally lists ${ids.length} vouchers for ${ymd(from)} to ${ymd(to)} but the copy has ${have.n}; not deleting ${have.gone}.`);
  const r = await pool.query(`delete from tally_voucher where date between $1 and $2 and id <> all($3::bigint[])`, [ymd(from), ymd(to), ids]);
  return r.rowCount ?? 0;
}

export async function runTallySync(): Promise<SyncRun> {
  const started = Date.now();
  const left = () => RUN_MS - (Date.now() - started);
  const client = await pool.connect();
  try {
    const { rows } = await client.query<{ ok: boolean }>(`select pg_try_advisory_lock($1) as ok`, [LOCK]);
    if (!rows[0]?.ok) return { ran: false, skipped: "busy", ms: Date.now() - started };
    const out: SyncRun = { ran: true, ms: 0 };
    try {
      let state: State;
      try {
        state = await companyState();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        await client.query(`update tally_sync set last_error = $1, last_error_at = now() where id = 1`, [msg]);
        return { ran: false, skipped: "tally-off", error: msg, ms: Date.now() - started };
      }
      const s = (await client.query<{
        alt_vch_id: string; alt_mst_id: string; vch_alter_id: string; backfill_to: Date | null; books_from: Date | null;
        check_month: Date | null; masters_at: Date | null; started: boolean;
      }>(`select alt_vch_id, alt_mst_id, vch_alter_id, backfill_to, books_from, check_month, masters_at,
                 (last_ok is not null or backfill_to is not null) as started from tally_sync where id = 1`)).rows[0];
      const booksFrom = state.booksFrom ?? (s.books_from ? dateOf(s.books_from) : new Date(2023, 3, 1));
      let vchAlter = Number(s.vch_alter_id);
      let backfillTo = s.backfill_to ? dateOf(s.backfill_to) : null;
      const today = dateOf(new Date());
      // the very first run: start the copy from today backwards, and take later changes from Tally's counter now
      if (!s.started) {
        backfillTo = FAR;
        vchAlter = state.altVchId;
        await client.query(`update tally_sync set backfill_to = $1, vch_alter_id = $2, books_from = $3 where id = 1`, [ymd(FAR), vchAlter, ymd(booksFrom)]);
      }
      const vouchersChanged = Number(s.alt_vch_id) !== state.altVchId;

      const recent = monthStart(addDays(monthStart(today), -1));
      // 2. what changed in the last two months since the last copy
      if (vouchersChanged && s.started) {
        const changed = await fetchVouchers(recent, FAR, vchAlter, REQ_MS);
        await tx((c) => saveVouchers(c, changed));
        vchAlter = Math.max(vchAlter, ...changed.map((v) => v.alterId));
        out.changed = changed.length;
        // a deletion only moves the counter: look for it where it almost always is, this month and the last
        out.deleted = await dropDeleted(recent, FAR);
        await client.query(`update tally_sync set vch_alter_id = $1, last_change = now() where id = 1`, [vchAlter]);
      }
      // 3. groups and ledgers (their balances move with every voucher)
      if (vouchersChanged || Number(s.alt_mst_id) !== state.altMstId || !s.masters_at || Date.now() - new Date(s.masters_at).getTime() > MASTERS_EVERY_MS) {
        out.masters = await syncMasters();
        await client.query(`update tally_sync set masters_at = now() where id = 1`);
      }
      await client.query(`update tally_sync set alt_vch_id = $1, alt_mst_id = $2 where id = 1`, [state.altVchId, state.altMstId]);

      // 4. the first copy, one week a run
      out.backfilled = 0;
      if (backfillTo && left() > 25_000) {
        const to = backfillTo;
        const from = to.getTime() === FAR.getTime() ? addDays(today, -6) : addDays(to, -6);
        const lo = from < booksFrom ? booksFrom : from;
        const vs = await fetchVouchers(lo, to, undefined, REQ_MS);
        await tx((c) => saveVouchers(c, vs));
        out.backfilled += vs.length;
        backfillTo = lo <= booksFrom ? null : addDays(lo, -1);
        // how far back the copy has ever been filled: only ever moves back
        await client.query(`update tally_sync set backfill_to = $1, filled_from = least(coalesce(filled_from, $2::date), $2::date) where id = 1`,
          [backfillTo ? ymd(backfillTo) : null, ymd(lo)]);
      }
      out.backfillTo = backfillTo ? ymd(backfillTo) : null;

      // 5. one older month, already copied, checked for edits and deletions; round the books
      const copiedFrom = backfillTo ? (backfillTo.getTime() === FAR.getTime() ? null : addDays(backfillTo, 1)) : booksFrom;
      const newest = monthStart(addDays(recent, -1));
      let m = s.check_month ? dateOf(s.check_month) : newest;
      if (m > newest || !copiedFrom || m < monthStart(copiedFrom) || m < copiedFrom) m = newest;
      if (copiedFrom && m >= copiedFrom && left() > 15_000) {
        const top = await one<{ alter: string }>(`select coalesce(max(alter_id), 0) as alter from tally_voucher where date between $1 and $2`, [ymd(m), ymd(monthEnd(m))]);
        const edited = await fetchVouchers(m, monthEnd(m), Number(top?.alter ?? 0), REQ_MS);
        await tx((c) => saveVouchers(c, edited));
        out.changed = (out.changed ?? 0) + edited.length;
        out.deleted = (out.deleted ?? 0) + (await dropDeleted(m, monthEnd(m)));
        const next = monthStart(addDays(m, -1));
        await client.query(`update tally_sync set check_month = $1 where id = 1`, [ymd(next < copiedFrom ? newest : next)]);
      }
      await client.query(`update tally_sync set last_ok = now(), last_error = null where id = 1`);
      // complaints whose sales return now shows in Tally are done
      if (out.changed) await matchReturnsInTally().catch((e) => console.error("[tally] sales returns:", e instanceof Error ? e.message : e));
      if (out.changed || out.deleted || out.backfilled) console.log(`[tally] ${out.changed ?? 0} changed, ${out.deleted ?? 0} deleted, ${out.backfilled} copied${out.backfillTo ? ` (copy back to ${out.backfillTo})` : ""}`);
    } catch (e) {
      out.error = e instanceof Error ? e.message : String(e);
      console.error("[tally] sync:", out.error);
      await client.query(`update tally_sync set last_error = $1, last_error_at = now() where id = 1`, [out.error]);
    } finally {
      await client.query(`select pg_advisory_unlock($1)`, [LOCK]);
    }
    out.ms = Date.now() - started;
    return out;
  } finally {
    client.release();
  }
}

/** Where the copy stands, for the screens: when Tally was last read, and how far back the copy goes. */
export async function syncStatus(): Promise<{
  lastOk: Date | null; lastError: string | null; lastErrorAt: Date | null; copiedFrom: string | null; complete: boolean;
  /** the copy holds every voucher dated from this day (yyyy-mm-dd) */
  filledFrom: string | null;
  booksFrom: string | null;
}> {
  const r = await one<{ last_ok: Date | null; last_error: string | null; last_error_at: Date | null; backfill_to: Date | null; books_from: Date | null; filled_from: Date | null }>(
    `select last_ok, last_error, last_error_at, backfill_to, books_from, filled_from from tally_sync where id = 1`,
  );
  const to = r?.backfill_to ? dateOf(r.backfill_to) : null;
  return {
    lastOk: r?.last_ok ?? null, lastError: r?.last_error ?? null, lastErrorAt: r?.last_error_at ?? null,
    copiedFrom: to ? (to.getTime() === FAR.getTime() ? null : ymd(addDays(to, 1))) : r?.books_from ? ymd(dateOf(r.books_from)) : null,
    complete: !!r?.last_ok && !to,
    filledFrom: r?.filled_from ? ymd(dateOf(r.filled_from)) : null,
    booksFrom: r?.books_from ? ymd(dateOf(r.books_from)) : null,
  };
}
