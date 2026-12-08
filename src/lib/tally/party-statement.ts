import "server-only";
import ExcelJS from "exceljs";
import { query, tx } from "@/lib/db";
import { ledgerBase } from "@/lib/tally/ledger-family";

/**
 * A party's own statement of our account (Reliance's SAP vendor statement), set beside our bill-wise payments: for each
 * of our bills, what they booked and what they say they still owe. Lines are tied to a bill by the bill number in
 * REFERENCE (written loosely: "VD/26-27/18670", "18670", " 18670", "18670.", "18670/1", "164O3") and the financial
 * year of its document date.
 */

/** The parties a statement can be uploaded for: Reliance's SAP statement. */
export const STATEMENT_PARTIES = ["reliance retail ltd", "reliance retail limited"];
export const takesStatement = (tallyName: string | null) => !!tallyName && STATEMENT_PARTIES.includes(ledgerBase(tallyName));

/** Their document types that are against one of our bills: the invoice, the GST they hold back, a later credit or debit. */
const BILL_TYPES = new Set(["G1", "KG", "GD"]);
const NEEDED = ["DT", "REFERENCE", "DOCDATE", "AMOUNT", "DD"] as const;

/** The financial year of a yyyy-mm-dd date: "26-27" for 1 Apr 2026 to 31 Mar 2027. */
export function fyOfDay(ymd: string): string {
  const y = Number(ymd.slice(0, 4));
  const s = Number(ymd.slice(5, 7)) >= 4 ? y : y - 1;
  return `${String(s % 100).padStart(2, "0")}-${String((s + 1) % 100).padStart(2, "0")}`;
}

/** The bill number in a reference as written: "VD/26-27/018670" -> "18670", "164O3" -> "16403", "8721/1" -> "8721". */
export function billNoOf(ref: string | null | undefined): string | null {
  let r = (ref ?? "").trim().toUpperCase().replace(/O/g, "0");
  if (r.startsWith("VD/")) r = r.split("/").at(-1) ?? "";
  const m = /^\d+/.exec(r);
  return m ? String(Number(m[0])) : null;
}

/** "14.07.2023", "2023-07-22", "2023-07-16T18:30:00.000+00:00" or an Excel date -> yyyy-mm-dd (India time). */
function ymd(v: unknown): string | null {
  if (v instanceof Date) return new Date(v.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const s = String(v ?? "").trim();
  let m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  m = /^(\d{4})-(\d{2})-(\d{2})T/.exec(s);
  if (m) return new Date(new Date(s).getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? s : null;
}

const text = (v: unknown): string => {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    const o = v as { result?: unknown; text?: unknown; richText?: Array<{ text: string }> };
    return String(o.result ?? o.text ?? (o.richText ? o.richText.map((r) => r.text).join("") : ""));
  }
  return String(v);
};

export interface StatementLine {
  line: number; docType: string; typeName: string | null; reference: string | null; billFy: string | null; billNo: string | null;
  docDate: string | null; docNo: string | null; poNo: string | null; amount: number; dueDate: string | null; status: string | null;
  clearingDoc: string | null; clearingDate: string | null; utr: string | null; text: string | null; postingDate: string | null; invoiceRef: string | null;
}

/** Reads the statement workbook. Throws with a plain message when it isn't one. */
export async function readStatement(data: ArrayBuffer): Promise<StatementLine[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error("The file has no sheet.");
  const head = (ws.getRow(1).values as unknown[]).map((v) => text(v).trim().toUpperCase());
  const col = (name: string) => head.indexOf(name);
  const missing = NEEDED.filter((n) => col(n) < 0);
  if (missing.length) throw new Error(`This isn't Reliance's statement of account: no ${missing.join(", ")} column.`);
  const out: StatementLine[] = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const get = (name: string) => (col(name) < 0 ? "" : text(row.getCell(col(name)).value).trim());
    const raw = (name: string) => (col(name) < 0 ? null : row.getCell(col(name)).value);
    const dt = get("DT");
    const amount = Number(get("AMOUNT").replace(/,/g, ""));
    if (!dt || !Number.isFinite(amount)) continue;
    const reference = get("REFERENCE") || null;
    const docDate = ymd(raw("DOCDATE"));
    const no = BILL_TYPES.has(dt) ? billNoOf(reference) : null;
    out.push({
      line: out.length + 1, docType: dt, typeName: get("TYPE") || null, reference,
      billFy: no && docDate ? fyOfDay(docDate) : null, billNo: no && docDate ? no : null,
      docDate, docNo: get("DOCNO") || null, poNo: get("PONO") || null, amount, dueDate: ymd(raw("DUEDATE")), status: get("DD") || null,
      clearingDoc: get("CLEARINGDOC") || null, clearingDate: ymd(raw("CLEARINGDOCUMENTDATE")), utr: get("UTRNO") || null,
      text: get("TEXT") || null, postingDate: ymd(raw("POSTING DATE")), invoiceRef: get("INVOICE REFERENCE NUMBER") || null,
    });
  }
  if (!out.length) throw new Error("No lines in the file.");
  return out;
}

/** Replaces the party's statement with [lines]. */
export async function saveStatement(tallyName: string, fileName: string, lines: StatementLine[], who: string): Promise<void> {
  const party = ledgerBase(tallyName);
  await tx(async (c) => {
    await c.query(`delete from party_statement where party = $1`, [party]);
    await c.query(`insert into party_statement (party, file_name, lines, uploaded_by) values ($1, $2, $3, $4)`, [party, fileName, lines.length, who]);
    for (let i = 0; i < lines.length; i += 500) {
      const part = lines.slice(i, i + 500);
      await c.query(
        `insert into party_statement_line (party, line, doc_type, type_name, reference, bill_fy, bill_no, doc_date, doc_no, po_no, amount, due_date,
                                           status, clearing_doc, clearing_date, utr, text, posting_date, invoice_ref)
         select $1, * from jsonb_to_recordset($2::jsonb) as x(line int, "docType" text, "typeName" text, reference text, "billFy" text, "billNo" text,
                "docDate" date, "docNo" text, "poNo" text, amount numeric, "dueDate" date, status text, "clearingDoc" text, "clearingDate" date,
                utr text, text text, "postingDate" date, "invoiceRef" text)`,
        [party, JSON.stringify(part)],
      );
    }
  });
}

/** What their statement says about one of our bills. */
export interface StatementBill {
  /** what they booked for the bill (their invoice line, after short quantity); null: no invoice line, only GST or credit lines */
  booked: number | null;
  /** what they say they still owe on it: the invoice not yet paid and the GST they still hold */
  owes: number;
  /** of which GST they hold back */
  gstHeld: number;
  /** OVER_DUE / DUE_LATER / DUE_TODAY of what is still open */
  status: string | null;
}

export interface Statement {
  fileName: string;
  uploadedAt: string;
  uploadedBy: string;
  /** the date of the last of our bills they have booked in it */
  upTo: string | null;
  /** the date of the first: our bills before it can't be in the file */
  from: string | null;
  /** everything still open in it, by its status: what they say they owe us in all */
  owes: number;
  byStatus: Array<{ status: string; amount: number }>;
  /** keyed "26-27|18670" */
  bills: Map<string, StatementBill>;
}

export const billKey = (no: string, date: string) => `${fyOfDay(date)}|${billNoOf(no)}`;

/** The party's latest statement, read for its bill-wise payments; null when none was uploaded. */
export async function loadStatement(tallyName: string | null): Promise<Statement | null> {
  if (!takesStatement(tallyName)) return null;
  const party = ledgerBase(tallyName!);
  const [head] = await query<{ file_name: string; uploaded_at: string; uploaded_by: string; up_to: string | null; from_day: string | null }>(
    `select s.file_name, s.uploaded_at::text, s.uploaded_by,
            (select to_char(max(doc_date), 'YYYY-MM-DD') from party_statement_line l where l.party = s.party and l.doc_type = 'G1') as up_to,
            (select to_char(min(doc_date), 'YYYY-MM-DD') from party_statement_line l where l.party = s.party and l.doc_type = 'G1') as from_day
       from party_statement s where s.party = $1`,
    [party],
  );
  if (!head) return null;
  const [bills, open] = await Promise.all([
    query<{ k: string; booked: number | null; owes: number; gst: number; status: string | null }>(
      `select bill_fy || '|' || bill_no as k,
              -sum(amount) filter (where doc_type = 'G1')::float8 as booked,
              -coalesce(sum(amount) filter (where status <> 'ALREADY_CLEARED'), 0)::float8 as owes,
              -coalesce(sum(amount) filter (where status <> 'ALREADY_CLEARED' and doc_type = 'KG'), 0)::float8 as gst,
              max(status) filter (where status <> 'ALREADY_CLEARED') as status
         from party_statement_line where party = $1 and bill_no is not null group by 1`,
      [party],
    ),
    query<{ status: string; amount: number }>(
      `select status, -sum(amount)::float8 as amount from party_statement_line
        where party = $1 and status <> 'ALREADY_CLEARED' group by 1 order by 1`,
      [party],
    ),
  ]);
  return {
    fileName: head.file_name, uploadedAt: head.uploaded_at, uploadedBy: head.uploaded_by, upTo: head.up_to, from: head.from_day,
    owes: open.reduce((t, o) => t + o.amount, 0), byStatus: open,
    bills: new Map(bills.map((b) => [b.k, { booked: b.booked, owes: b.owes, gstHeld: b.gst, status: b.status }])),
  };
}

/**
 * Whether the party has paid one of our bills, going by their statement only (not by the payments in Tally):
 * - settled: in their file with nothing left open;
 * - owes: in their file with an unpaid invoice or GST still held (`unpaid` is that amount);
 * - missing: not in their file, or only GST / credit lines with no invoice: not paid as far as they're concerned
 *   (`unpaid` is the bill less the sales returns / CNs we made against it);
 * - returned: not in their file, but our sales returns / CNs cover the whole bill: nothing for them to pay;
 * - before: made before their file starts, so it can't say.
 */
export type PaidByThem = "settled" | "owes" | "missing" | "returned" | "before";
export function paidByThem(st: Statement, b: { no: string; date: string; amount: number; cn: number }): { state: PaidByThem; unpaid: number; line: StatementBill | null } {
  const line = st.bills.get(billKey(b.no, b.date)) ?? null;
  // not a sale (a bill of nil or less): nothing for them to pay
  if (b.amount <= 0) return { state: "settled", unpaid: 0, line };
  if (line && line.booked !== null) return Math.abs(line.owes) >= 0.005 ? { state: "owes", unpaid: line.owes, line } : { state: "settled", unpaid: 0, line };
  if (st.from && b.date < st.from && !line) return { state: "before", unpaid: 0, line };
  const left = Math.round((b.amount - b.cn) * 100) / 100;
  return left < 1 ? { state: "returned", unpaid: 0, line } : { state: "missing", unpaid: left, line };
}
