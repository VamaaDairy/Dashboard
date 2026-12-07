import "server-only";
import { TALLY_COMPANY, esc, num, post, tag, toTallyDate } from "@/lib/outstandings/tally";

/**
 * Vouchers exactly as Tally holds them: number, date, narration, the items (quantity, rate, discount, amount, batch),
 * every ledger line (the party, the sales ledger, CGST / SGST / IGST, round off, the bank on a receipt…) and the bills
 * each line was set against. Read only (an export request); nothing is written to Tally.
 */

export interface VoucherItem { name: string; qty: string; rate: string; discount: number; amount: number; batch: string | null; hsn?: string | null; godown?: string | null }
/** Bill-to / ship-to / dispatch-from, as printed on the voucher. */
export interface VoucherParty { name: string; address: string[]; gstin: string | null; regType: string | null; state: string | null; pincode: string | null; place: string | null; country: string | null }
/** Everything else on the voucher, for the full view. Empty parts are left out. */
export interface VoucherDetails {
  billTo?: VoucherParty;
  shipTo?: VoucherParty;
  dispatchFrom?: VoucherParty;
  placeOfSupply?: string;
  ourGstin?: string;
  referenceDate?: string;
  enteredBy?: string;
  /** yyyy-mm-dd hh:mm */
  alteredAt?: string;
  irn?: string; ackNo?: string; ackDate?: string;
  dispatchDoc?: string; dispatchedThrough?: string; destination?: string; vehicle?: string;
  orderRef?: string; terms?: string; dueDate?: string;
}
/** A bill allocation: [amount] without its side, [side] 1 credit / -1 debit (the sign Tally gives it). */
export interface VoucherBill { name: string; type: string; amount: number; side?: 1 | -1 }
/** A ledger line as Tally keeps it: negative is a debit. */
export interface VoucherEntry { ledger: string; amount: number; bills: VoucherBill[] }
export interface RawVoucher {
  /** Tally's own id (MASTERID) */
  id: number;
  guid: string;
  /** grows with every change to the voucher */
  alterId: number;
  /** yyyy-mm-dd */
  date: string;
  type: string;
  number: string;
  narration: string;
  reference: string;
  /** cancelled or optional: not in the books */
  void: boolean;
  details: VoucherDetails;
  entries: VoucherEntry[];
  items: VoucherItem[];
}

/** One voucher as a party's ledger shows it. */
export interface VoucherLine { ledger: string; amount: number }
export interface TallyVoucher {
  id: number;
  date: string;
  type: string;
  number: string;
  narration: string;
  reference: string;
  /** the party's side: positive is what it added to the account (a bill), negative what it took off (a payment) */
  partyAmount: number;
  items: VoucherItem[];
  /** the other ledger lines: positive a credit (sales, tax), negative a debit (bank) */
  lines: VoucherLine[];
  /** the party's bill-wise allocations */
  bills: VoucherBill[];
  details?: VoucherDetails;
}

const list = (chunk: string, el: string) => chunk.match(new RegExp(`<${el}\\.LIST>[\\s\\S]*?</${el}\\.LIST>`, "g")) ?? [];
const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
const r2 = (n: number) => Math.round(n * 100) / 100;
const isoOf = (d: string) => (/^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : d);

const FETCH = [
  "Date", "Guid", "AlterId", "VoucherTypeName", "VoucherNumber", "MasterId", "Narration", "Reference", "ReferenceDate", "IsCancelled", "IsOptional",
  "EnteredBy", "UpdatedDateTime",
  "PartyName", "PartyMailingName", "BasicBuyerAddress", "PartyGSTIN", "GSTRegistrationType", "StateName", "PartyPincode", "BillToPlace",
  "PlaceOfSupply", "CountryOfResidence",
  "ConsigneeMailingName", "ConsigneeGSTIN", "ConsigneeStateName", "ConsigneePincode", "ShipToPlace", "ConsigneeCountryName",
  "DispatchFromName", "DispatchFromAddress", "DispatchFromPlace", "DispatchFromPincode", "DispatchFromStateName", "CmpGSTIN",
  "IRN", "IRNAckNo", "IRNAckDate", "BasicShipDocumentNo", "BasicShippedBy", "BasicFinalDestination", "BasicShipVesselNo",
  "BasicOrderRef", "BasicOrderTerms", "BasicDueDateOfPymt",
  "AllInventoryEntries.StockItemName", "AllInventoryEntries.BilledQty", "AllInventoryEntries.Rate", "AllInventoryEntries.Discount",
  "AllInventoryEntries.Amount", "AllInventoryEntries.GSTHSNName", "AllInventoryEntries.BatchAllocations.BatchName",
  "AllInventoryEntries.BatchAllocations.GodownName",
  "AllLedgerEntries.LedgerName", "AllLedgerEntries.Amount",
  "AllLedgerEntries.BillAllocations.Name", "AllLedgerEntries.BillAllocations.BillType", "AllLedgerEntries.BillAllocations.Amount",
].join(",");

/** Every value of a repeated tag inside its .LIST (address lines). */
const lines = (chunk: string, el: string) =>
  (new RegExp(`<${el}\\.LIST[^>]*>([\\s\\S]*?)</${el}\\.LIST>`).exec(chunk)?.[1].match(new RegExp(`<${el}[^>]*>[^<]*</${el}>`, "g")) ?? [])
    .map((x) => tag(x, el)).filter(Boolean);
const val = (chunk: string, el: string) => {
  const v = tag(chunk, el);
  return v && !/^(not applicable|unknown)$/i.test(v) ? v : "";
};
const shown = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "" && v !== null && v !== undefined && !(Array.isArray(v) && !v.length))) as T;
const partyOf = (p: VoucherParty): VoucherParty | undefined => (p.name || p.address.length || p.gstin ? p : undefined);

function detailsOf(top: string): VoucherDetails {
  const when = val(top, "UPDATEDDATETIME");
  return shown({
    billTo: partyOf({
      name: val(top, "PARTYMAILINGNAME") || val(top, "PARTYNAME"),
      address: lines(top, "BASICBUYERADDRESS").length ? lines(top, "BASICBUYERADDRESS") : lines(top, "ADDRESS"),
      gstin: val(top, "PARTYGSTIN") || null, regType: val(top, "GSTREGISTRATIONTYPE") || null, state: val(top, "STATENAME") || null,
      pincode: val(top, "PARTYPINCODE") || null, place: val(top, "BILLTOPLACE") || null, country: val(top, "COUNTRYOFRESIDENCE") || null,
    }),
    shipTo: partyOf({
      name: val(top, "CONSIGNEEMAILINGNAME"), address: lines(top, "BASICSHIPTOADDRESS").length ? lines(top, "BASICSHIPTOADDRESS") : lines(top, "CONSIGNEEADDRESS"),
      gstin: val(top, "CONSIGNEEGSTIN") || null, regType: null, state: val(top, "CONSIGNEESTATENAME") || null,
      pincode: val(top, "CONSIGNEEPINCODE") || null, place: val(top, "SHIPTOPLACE") || null, country: val(top, "CONSIGNEECOUNTRYNAME") || null,
    }),
    dispatchFrom: partyOf({
      name: val(top, "DISPATCHFROMNAME"), address: lines(top, "DISPATCHFROMADDRESS"), gstin: null, regType: null,
      state: val(top, "DISPATCHFROMSTATENAME") || null, pincode: val(top, "DISPATCHFROMPINCODE") || null, place: val(top, "DISPATCHFROMPLACE") || null, country: null,
    }),
    placeOfSupply: val(top, "PLACEOFSUPPLY"), ourGstin: val(top, "CMPGSTIN"),
    referenceDate: isoOf(val(top, "REFERENCEDATE")), enteredBy: val(top, "ENTEREDBY"),
    alteredAt: /^\d{12}/.test(when) ? `${isoOf(when.slice(0, 8))} ${when.slice(8, 10)}:${when.slice(10, 12)}` : "",
    irn: val(top, "IRN"), ackNo: val(top, "IRNACKNO"), ackDate: isoOf(val(top, "IRNACKDATE")),
    dispatchDoc: val(top, "BASICSHIPDOCUMENTNO"), dispatchedThrough: val(top, "BASICSHIPPEDBY"), destination: val(top, "BASICFINALDESTINATION"),
    vehicle: val(top, "BASICSHIPVESSELNO"), orderRef: val(top, "BASICORDERREF"), terms: val(top, "BASICORDERTERMS"), dueDate: val(top, "BASICDUEDATEOFPYMT"),
  });
}

export function parseVoucher(chunk: string): RawVoucher {
  // the ledger lines sit outside the inventory lines, which carry their own accounting allocations
  const outer = chunk.replace(/<ALLINVENTORYENTRIES\.LIST>[\s\S]*?<\/ALLINVENTORYENTRIES\.LIST>/g, "");
  const entries = list(outer, "ALLLEDGERENTRIES").map((l) => ({
    ledger: tag(l, "LEDGERNAME"),
    amount: r2(num(tag(l.replace(/<BILLALLOCATIONS\.LIST>[\s\S]*?<\/BILLALLOCATIONS\.LIST>/g, ""), "AMOUNT"))),
    bills: list(l, "BILLALLOCATIONS").map((b) => {
      const amount = num(tag(b, "AMOUNT"));
      return { name: tag(b, "NAME"), type: tag(b, "BILLTYPE"), amount: r2(Math.abs(amount)), side: (amount < 0 ? -1 : 1) as 1 | -1 };
    }).filter((b) => b.name),
  })).filter((e) => e.ledger);
  const items = list(chunk, "ALLINVENTORYENTRIES").map((i) => {
    const head = i.replace(/<(BATCHALLOCATIONS|ACCOUNTINGALLOCATIONS)\.LIST>[\s\S]*?<\/\1\.LIST>/g, "");
    return {
      name: tag(head, "STOCKITEMNAME"),
      qty: tidy(tag(head, "BILLEDQTY")),
      rate: tidy(tag(head, "RATE")),
      discount: num(tag(head, "DISCOUNT")),
      amount: r2(Math.abs(num(tag(head, "AMOUNT")))),
      batch: tag(i, "BATCHNAME") || null,
      hsn: val(head, "GSTHSNNAME") || null,
      godown: tag(i, "GODOWNNAME") || null,
    };
  }).filter((i) => i.name);
  return {
    id: num(tag(chunk, "MASTERID")),
    guid: tag(chunk, "GUID"),
    alterId: num(tag(chunk, "ALTERID")),
    date: isoOf(tag(chunk, "DATE")),
    type: tag(chunk, "VOUCHERTYPENAME"),
    number: tag(chunk, "VOUCHERNUMBER"),
    narration: tag(chunk, "NARRATION"),
    reference: tag(chunk, "REFERENCE"),
    void: tag(chunk, "ISCANCELLED") === "Yes" || tag(chunk, "ISOPTIONAL") === "Yes",
    // the voucher's own fields, outside its item and ledger lines
    details: detailsOf(outer.replace(/<ALLLEDGERENTRIES\.LIST>[\s\S]*?<\/ALLLEDGERENTRIES\.LIST>/g, "")),
    entries, items,
  };
}

/** A voucher as [ledger]'s ledger shows it. */
export function asPartyVoucher(v: Pick<RawVoucher, "id" | "date" | "type" | "number" | "narration" | "reference" | "entries" | "items"> & { details?: VoucherDetails | null }, ledger: string): TallyVoucher {
  const own = v.entries.filter((e) => e.ledger === ledger);
  return {
    id: v.id, date: v.date, type: v.type, number: v.number, narration: v.narration, reference: v.reference,
    // Tally: a debit is negative
    partyAmount: r2(-own.reduce((s, e) => s + e.amount, 0)),
    items: v.items,
    lines: v.entries.filter((e) => e.ledger !== ledger).map((e) => ({ ledger: e.ledger, amount: e.amount })),
    bills: own.flatMap((e) => e.bills),
    details: v.details ?? undefined,
  };
}

const envelope = (id: string, from: Date, to: Date, body: string) => `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>${id}</ID></HEADER><BODY><DESC><STATICVARIABLES>
<SVCURRENTCOMPANY>${esc(TALLY_COMPANY)}</SVCURRENTCOMPANY><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
<SVFROMDATE TYPE="Date">${toTallyDate(from)}</SVFROMDATE><SVTODATE TYPE="Date">${toTallyDate(to)}</SVTODATE>
</STATICVARIABLES><TDL><TDLMESSAGE>${body}</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;

/**
 * Every voucher dated [from, to], or only those changed since [sinceAlterId] (any date in that range), in full.
 * Includes cancelled / optional ones, marked `void`, so a copy can drop them.
 */
export async function fetchVouchers(from: Date, to: Date, sinceAlterId?: number, timeoutMs = 300_000): Promise<RawVoucher[]> {
  const filter = sinceAlterId !== undefined
    ? `<FILTER>GaiaChanged</FILTER></COLLECTION><SYSTEM TYPE="Formulae" NAME="GaiaChanged">$AlterId &gt; ${Math.floor(sinceAlterId)}</SYSTEM>`
    : `</COLLECTION>`;
  const xml = envelope("GaiaVch", from, to, `<COLLECTION NAME="GaiaVch" ISMODIFY="No"><TYPE>Voucher</TYPE><FETCH>${FETCH}</FETCH>${filter}`);
  const body = await post(xml, timeoutMs, 2);
  return (body.match(/<VOUCHER[\s>][\s\S]*?<\/VOUCHER>/g) ?? []).map(parseVoucher).filter((v) => v.id > 0);
}

/** The ids of the vouchers dated [from, to] that are in the books (not cancelled or optional). */
export async function fetchVoucherIds(from: Date, to: Date): Promise<number[]> {
  const xml = envelope("GaiaVchIds", from, to,
    `<COLLECTION NAME="GaiaVchIds" ISMODIFY="No"><TYPE>Voucher</TYPE><FETCH>MasterId,IsCancelled,IsOptional</FETCH></COLLECTION>`);
  const body = await post(xml, 300_000, 2);
  return (body.match(/<VOUCHER[\s>][\s\S]*?<\/VOUCHER>/g) ?? [])
    .filter((c) => tag(c, "ISCANCELLED") !== "Yes" && tag(c, "ISOPTIONAL") !== "Yes")
    .map((c) => num(tag(c, "MASTERID")))
    .filter((n) => n > 0);
}

/** Every voucher in [from, to] that touches [ledger], as its ledger shows it (straight from Tally). */
export async function partyVouchers(ledger: string, from: Date, to: Date): Promise<TallyVoucher[]> {
  const q = ledger.replace(/"/g, "");
  const xml = envelope("GaiaPartyVch", from, to, `<COLLECTION NAME="GaiaPartyVch" ISMODIFY="No"><TYPE>Voucher</TYPE><FILTER>GaiaInParty</FILTER><FETCH>${FETCH}</FETCH></COLLECTION>
<SYSTEM TYPE="Formulae" NAME="GaiaInParty">$$FilterCount:AllLedgerEntries:GaiaIsParty &gt; 0</SYSTEM>
<SYSTEM TYPE="Formulae" NAME="GaiaIsParty">$LedgerName = "${esc(q)}"</SYSTEM>`);
  const body = await post(xml, 60_000, 2);
  return (body.match(/<VOUCHER[\s>][\s\S]*?<\/VOUCHER>/g) ?? []).map(parseVoucher).filter((v) => !v.void).map((v) => asPartyVoucher(v, ledger));
}
