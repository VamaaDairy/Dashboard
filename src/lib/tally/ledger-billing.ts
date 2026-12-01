import { num, tag } from "@/lib/outstandings/tally";

/**
 * The billing details on one Tally ledger master: the name and address bills are printed with, state, pincode,
 * country, PAN, contact, and the credit limit and credit days set in Tally. TallyPrime keeps the address in dated
 * mailing-details blocks (LEDMAILINGDETAILS.LIST, the latest one in force); older books keep it on the ledger itself -
 * both are read, the dated block winning.
 */

export const BILLING_FETCH = [
  "MailingName", "Address", "LedStateName", "PinCode", "CountryName", "LedMailingDetails",
  "CreditLimit", "BillCreditPeriod", "IncomeTaxNumber", "LedgerContact", "LedgerMobile", "GSTRegistrationType",
];

export interface LedgerBilling {
  mailingName: string | null;
  address: string | null;
  state: string | null;
  pincode: string | null;
  country: string | null;
  pan: string | null;
  contact: string | null;
  mobile: string | null;
  gstType: string | null;
  creditLimit: number | null;
  creditDays: string | null;
}

const clean = (v: string) => (v && !/^(not applicable|unknown|any)$/i.test(v.trim()) ? v.trim() : "");

/** Every <el> inside the first <el>.LIST of a chunk (address lines). */
function listOf(chunk: string, el: string): string[] {
  const block = new RegExp(`<${el}\\.LIST[^>]*>([\\s\\S]*?)</${el}\\.LIST>`).exec(chunk)?.[1] ?? "";
  return (block.match(new RegExp(`<${el}(?:\\s[^>]*)?>[^<]*</${el}>`, "g")) ?? []).map((x) => clean(tag(x, el))).filter(Boolean);
}

/** The credit period as Tally writes it ("30 Days", "30"); a due date it keeps as written. */
function creditDays(raw: string): string | null {
  const v = clean(raw);
  if (!v) return null;
  const n = /^(\d+)\s*(days?)?$/i.exec(v);
  return n ? `${n[1]} days` : v;
}

export function ledgerBilling(chunk: string): LedgerBilling {
  // the dated mailing blocks: the latest (by APPLICABLEFROM) wins
  const blocks = (chunk.match(/<LEDMAILINGDETAILS\.LIST[^>]*>[\s\S]*?<\/LEDMAILINGDETAILS\.LIST>/g) ?? [])
    .map((b) => ({ b, from: tag(b, "APPLICABLEFROM") }))
    .sort((x, y) => x.from.localeCompare(y.from));
  const m = blocks.length ? blocks[blocks.length - 1].b : "";
  const addr = (m ? listOf(m, "ADDRESS") : []).length ? listOf(m, "ADDRESS") : listOf(chunk, "ADDRESS");
  const mailing = clean(m ? tag(m, "MAILINGNAME") : "") || listOf(chunk, "MAILINGNAME")[0] || clean(tag(chunk, "MAILINGNAME"));
  const limit = clean(tag(chunk, "CREDITLIMIT"));
  return {
    mailingName: mailing || null,
    address: addr.length ? addr.join(", ") : null,
    state: clean(m ? tag(m, "STATE") : "") || clean(tag(chunk, "LEDSTATENAME")) || clean(tag(chunk, "STATENAME")) || null,
    pincode: clean(m ? tag(m, "PINCODE") : "") || clean(tag(chunk, "PINCODE")) || null,
    country: clean(m ? tag(m, "COUNTRY") : "") || clean(tag(chunk, "COUNTRYNAME")) || null,
    pan: clean(tag(chunk, "INCOMETAXNUMBER")).toUpperCase() || null,
    contact: clean(tag(chunk, "LEDGERCONTACT")) || null,
    mobile: clean(tag(chunk, "LEDGERMOBILE")) || null,
    gstType: clean(tag(chunk, "GSTREGISTRATIONTYPE")) || null,
    // Tally writes a debit limit as a negative amount; the limit itself is the size
    creditLimit: limit ? Math.abs(num(limit)) || null : null,
    creditDays: creditDays(tag(chunk, "BILLCREDITPERIOD")),
  };
}
