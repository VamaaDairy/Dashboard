import "server-only";
import { TALLY_COMPANY, esc, num, post, tag, toTallyDate } from "@/lib/outstandings/tally";

/**
 * A party's vouchers exactly as Tally holds them: number, date, narration, the items (quantity, rate, discount,
 * amount, batch), every ledger line (sales ledger, CGST / SGST / IGST, round off, the bank on a receipt…) and the
 * bills a payment or credit note was set against. Read only (an export request); nothing is written to Tally.
 */

export interface VoucherItem { name: string; qty: string; rate: string; discount: number; amount: number; batch: string | null }
/** A ledger line of the voucher other than the party's own: positive is a credit (sales, tax), negative a debit (bank). */
export interface VoucherLine { ledger: string; amount: number }
export interface VoucherBill { name: string; type: string; amount: number }
export interface TallyVoucher {
  /** Tally's own id for the voucher */
  id: number;
  /** yyyy-mm-dd */
  date: string;
  type: string;
  number: string;
  narration: string;
  reference: string;
  /** the party's side: positive is what it added to the account (a bill), negative what it took off (a payment) */
  partyAmount: number;
  items: VoucherItem[];
  lines: VoucherLine[];
  bills: VoucherBill[];
}

const list = (chunk: string, el: string) => chunk.match(new RegExp(`<${el}\\.LIST>[\\s\\S]*?</${el}\\.LIST>`, "g")) ?? [];
const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
const r2 = (n: number) => Math.round(n * 100) / 100;
const isoOf = (d: string) => (/^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : d);

const FETCH = [
  "Date", "VoucherTypeName", "VoucherNumber", "MasterId", "Narration", "Reference", "IsCancelled", "IsOptional",
  "AllInventoryEntries.StockItemName", "AllInventoryEntries.BilledQty", "AllInventoryEntries.Rate", "AllInventoryEntries.Discount",
  "AllInventoryEntries.Amount", "AllInventoryEntries.BatchAllocations.BatchName",
  "AllLedgerEntries.LedgerName", "AllLedgerEntries.Amount",
  "AllLedgerEntries.BillAllocations.Name", "AllLedgerEntries.BillAllocations.BillType", "AllLedgerEntries.BillAllocations.Amount",
].join(",");

function parse(chunk: string, ledger: string): TallyVoucher | null {
  if (tag(chunk, "ISCANCELLED") === "Yes" || tag(chunk, "ISOPTIONAL") === "Yes") return null;
  // the ledger lines sit outside the inventory lines, which carry their own accounting allocations
  const outer = chunk.replace(/<ALLINVENTORYENTRIES\.LIST>[\s\S]*?<\/ALLINVENTORYENTRIES\.LIST>/g, "");
  let party = 0;
  const lines: VoucherLine[] = [];
  const bills: VoucherBill[] = [];
  for (const l of list(outer, "ALLLEDGERENTRIES")) {
    const name = tag(l, "LEDGERNAME");
    const amount = num(tag(l.replace(/<BILLALLOCATIONS\.LIST>[\s\S]*?<\/BILLALLOCATIONS\.LIST>/g, ""), "AMOUNT"));
    if (name === ledger) {
      party += amount;
      for (const b of list(l, "BILLALLOCATIONS")) {
        const bn = tag(b, "NAME");
        if (bn) bills.push({ name: bn, type: tag(b, "BILLTYPE"), amount: r2(Math.abs(num(tag(b, "AMOUNT")))) });
      }
    } else if (name) lines.push({ ledger: name, amount: r2(amount) });
  }
  const items = list(chunk, "ALLINVENTORYENTRIES").map((i) => {
    const head = i.replace(/<(BATCHALLOCATIONS|ACCOUNTINGALLOCATIONS)\.LIST>[\s\S]*?<\/\1\.LIST>/g, "");
    return {
      name: tag(head, "STOCKITEMNAME"),
      qty: tidy(tag(head, "BILLEDQTY")),
      rate: tidy(tag(head, "RATE")),
      discount: num(tag(head, "DISCOUNT")),
      amount: r2(Math.abs(num(tag(head, "AMOUNT")))),
      batch: tag(i, "BATCHNAME") || null,
    };
  }).filter((i) => i.name);
  return {
    id: num(tag(chunk, "MASTERID")),
    date: isoOf(tag(chunk, "DATE")),
    type: tag(chunk, "VOUCHERTYPENAME"),
    number: tag(chunk, "VOUCHERNUMBER"),
    narration: tag(chunk, "NARRATION"),
    reference: tag(chunk, "REFERENCE"),
    // Tally: a debit is negative
    partyAmount: r2(-party),
    items, lines, bills,
  };
}

/** Every voucher in [from, to] that touches [ledger], in Tally's order. */
export async function partyVouchers(ledger: string, from: Date, to: Date): Promise<TallyVoucher[]> {
  const q = ledger.replace(/"/g, "");
  const xml = `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>GaiaPartyVch</ID></HEADER><BODY><DESC><STATICVARIABLES>
<SVCURRENTCOMPANY>${esc(TALLY_COMPANY)}</SVCURRENTCOMPANY><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
<SVFROMDATE TYPE="Date">${toTallyDate(from)}</SVFROMDATE><SVTODATE TYPE="Date">${toTallyDate(to)}</SVTODATE>
</STATICVARIABLES><TDL><TDLMESSAGE>
<COLLECTION NAME="GaiaPartyVch" ISMODIFY="No"><TYPE>Voucher</TYPE><FILTER>GaiaInParty</FILTER><FETCH>${FETCH}</FETCH></COLLECTION>
<SYSTEM TYPE="Formulae" NAME="GaiaInParty">$$FilterCount:AllLedgerEntries:GaiaIsParty &gt; 0</SYSTEM>
<SYSTEM TYPE="Formulae" NAME="GaiaIsParty">$LedgerName = "${esc(q)}"</SYSTEM>
</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
  const body = await post(xml, 60_000, 2);
  const out: TallyVoucher[] = [];
  for (const c of body.match(/<VOUCHER\s[\s\S]*?<\/VOUCHER>/g) ?? []) {
    const v = parse(c, ledger);
    if (v) out.push(v);
  }
  return out;
}
