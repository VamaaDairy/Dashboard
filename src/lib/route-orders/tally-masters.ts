import type { Bill } from "./calc";

/**
 * The masters a day's bills need, as a Tally import file. Import it before the bills into a company that doesn't have
 * them yet (a test company): the party ledgers with their address and GSTIN, the sales, GST and Roundoff ledgers,
 * the account groups above them, the stock items, their units and the Plant godown. Every detail is taken from our copy
 * of the main Tally company. It carries no ACTION, so Tally follows the import screen's "if master already exists":
 * pick "Ignore duplicates" and nothing that is already there changes.
 */

/** Tally's own groups: in every company already, never created. */
const PRIMARY = new Set([
  "Branch / Divisions", "Capital Account", "Current Assets", "Current Liabilities", "Direct Expenses", "Direct Incomes",
  "Fixed Assets", "Indirect Expenses", "Indirect Incomes", "Investments", "Loans (Liability)", "Misc. Expenses (ASSET)",
  "Purchase Accounts", "Sales Accounts", "Suspense A/c", "Bank Accounts", "Bank OD A/c", "Cash-in-Hand", "Deposits (Asset)",
  "Duties & Taxes", "Loans & Advances (Asset)", "Provisions", "Reserves & Surplus", "Secured Loans", "Stock-in-Hand",
  "Sundry Creditors", "Sundry Debtors", "Unsecured Loans", "Primary",
].map((n) => n.toLowerCase()));
export const isPrimaryGroup = (name: string) => PRIMARY.has(name.trim().toLowerCase());

export const GODOWN = "Plant";

/** The ledgers, items and units the bills name, as the bills XML (tally-xml.ts) writes them. */
export function namesUsed(bills: Bill[]) {
  const parties = new Set<string>(), sales = new Set<string>(), taxes = new Set<string>(), items = new Map<string, string>();
  let roundoff = false;
  for (const b of bills) {
    parties.add(b.ledger);
    for (const l of b.lines) { sales.add(l.ledger); if (!items.has(l.item)) items.set(l.item, l.unit); }
    if (b.igst > 0) taxes.add("Output IGST 5%");
    if (b.cgst > 0) { taxes.add("Out Put CGST 2.5%"); taxes.add("Out Put SGST 2.5%"); }
    if (Math.abs(b.roundoff) >= 0.005) roundoff = true;
  }
  return { parties: [...parties], sales: [...sales], taxes: [...taxes], roundoff, items };
}

/** A ledger as our copy of Tally has it. */
export interface LedgerMaster {
  name: string; parent: string | null; mailingName: string | null; address: string | null; state: string | null; pincode: string | null;
  country: string | null; gstin: string | null; gstType: string | null; pan: string | null;
}
export interface MasterSet {
  /** parents first */
  groups: Array<{ name: string; parent: string }>;
  parties: LedgerMaster[];
  /** sales ledgers and Roundoff */
  others: LedgerMaster[];
  taxes: LedgerMaster[];
  items: Array<{ name: string; unit: string }>;
  units: string[];
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const lines = (a: string | null) => (a ?? "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);

function ledger(l: LedgerMaster, fallbackParent: string, extra: string[] = []): string {
  const x: string[] = [];
  const t = (n: string, v: string | null | undefined) => { if (v) x.push(`<${n}>${esc(v)}</${n}>`); };
  x.push(`<TALLYMESSAGE xmlns:UDF="TallyUDF">`, `<LEDGER NAME="${esc(l.name)}">`);
  x.push(`<NAME.LIST TYPE="String"><NAME>${esc(l.name)}</NAME></NAME.LIST>`);
  t("PARENT", l.parent || fallbackParent);
  x.push(...extra);
  return x.join("\r\n");
}
const close = `</LEDGER>\r\n</TALLYMESSAGE>`;

function partyLedger(l: LedgerMaster): string {
  const x: string[] = [];
  const t = (n: string, v: string | null | undefined) => { if (v) x.push(`<${n}>${esc(v)}</${n}>`); };
  t("ISBILLWISEON", "Yes");
  const addr = lines(l.address);
  if (addr.length) {
    x.push(`<ADDRESS.LIST TYPE="String">`);
    for (const a of addr) t("ADDRESS", a);
    x.push(`</ADDRESS.LIST>`);
  }
  x.push(`<MAILINGNAME.LIST TYPE="String"><MAILINGNAME>${esc(l.mailingName || l.name)}</MAILINGNAME></MAILINGNAME.LIST>`);
  t("LEDSTATENAME", l.state);
  t("STATENAME", l.state);
  t("PINCODE", l.pincode);
  t("COUNTRYNAME", l.country || "India");
  t("INCOMETAXNUMBER", l.pan);
  t("GSTREGISTRATIONTYPE", l.gstType || (l.gstin ? "Regular" : "Unregistered"));
  t("PARTYGSTIN", l.gstin);
  return ledger(l, "Sundry Debtors", x) + "\r\n" + close;
}

function taxLedger(l: LedgerMaster): string {
  const head = /IGST/i.test(l.name) ? "Integrated Tax" : /CGST/i.test(l.name) ? "Central Tax" : "State Tax";
  const rate = /([\d.]+)\s*%/.exec(l.name)?.[1];
  const x = [`<TAXTYPE>GST</TAXTYPE>`, `<GSTDUTYHEAD>${head}</GSTDUTYHEAD>`];
  if (rate) x.push(`<RATEOFTAXCALCULATION>${rate}</RATEOFTAXCALCULATION>`);
  return ledger(l, "Duties & Taxes", x) + "\r\n" + close;
}

/** The masters import file. */
export function mastersXml(m: MasterSet): string {
  const msg: string[] = [];
  for (const u of m.units) {
    msg.push([`<TALLYMESSAGE xmlns:UDF="TallyUDF">`, `<UNIT NAME="${esc(u)}">`, `<NAME>${esc(u)}</NAME>`, `<ISSIMPLEUNIT>Yes</ISSIMPLEUNIT>`,
      `<DECIMALPLACES>2</DECIMALPLACES>`, `</UNIT>`, `</TALLYMESSAGE>`].join("\r\n"));
  }
  msg.push([`<TALLYMESSAGE xmlns:UDF="TallyUDF">`, `<GODOWN NAME="${GODOWN}">`, `<NAME.LIST TYPE="String"><NAME>${GODOWN}</NAME></NAME.LIST>`,
    `</GODOWN>`, `</TALLYMESSAGE>`].join("\r\n"));
  for (const g of m.groups) {
    msg.push([`<TALLYMESSAGE xmlns:UDF="TallyUDF">`, `<GROUP NAME="${esc(g.name)}">`, `<NAME.LIST TYPE="String"><NAME>${esc(g.name)}</NAME></NAME.LIST>`,
      `<PARENT>${esc(g.parent)}</PARENT>`, `</GROUP>`, `</TALLYMESSAGE>`].join("\r\n"));
  }
  for (const l of m.others) msg.push(ledger(l, /round/i.test(l.name) ? "Indirect Expenses" : "Sales Accounts") + "\r\n" + close);
  for (const l of m.taxes) msg.push(taxLedger(l));
  for (const l of m.parties) msg.push(partyLedger(l));
  for (const i of m.items) {
    msg.push([`<TALLYMESSAGE xmlns:UDF="TallyUDF">`, `<STOCKITEM NAME="${esc(i.name)}">`, `<NAME.LIST TYPE="String"><NAME>${esc(i.name)}</NAME></NAME.LIST>`,
      `<BASEUNITS>${esc(i.unit)}</BASEUNITS>`, `<ISBATCHWISEON>Yes</ISBATCHWISEON>`, `<ISPERISHABLEON>Yes</ISPERISHABLEON>`,
      `<HASMFGDATE>No</HASMFGDATE>`, `</STOCKITEM>`, `</TALLYMESSAGE>`].join("\r\n"));
  }
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<ENVELOPE>`,
    `<HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>`,
    `<BODY><IMPORTDATA>`,
    `<REQUESTDESC><REPORTNAME>All Masters</REPORTNAME></REQUESTDESC>`,
    `<REQUESTDATA>`,
    ...msg,
    `</REQUESTDATA>`,
    `</IMPORTDATA></BODY>`,
    `</ENVELOPE>`,
  ].join("\r\n");
}

/** Orders groups so each comes after its parent, keeping only those Tally doesn't have already. */
export function groupChain(start: Array<string | null>, parentOf: Map<string, string | null>): Array<{ name: string; parent: string }> {
  const out: Array<{ name: string; parent: string }> = [];
  const seen = new Set<string>();
  const visit = (name: string | null, depth: number) => {
    if (!name || isPrimaryGroup(name) || seen.has(name) || depth > 20) return;
    seen.add(name);
    const parent = parentOf.get(name) ?? null;
    visit(parent, depth + 1);
    out.push({ name, parent: parent && parent.trim() ? parent : "Primary" });
  };
  for (const s of start) visit(s, 0);
  return out;
}
