import "server-only";
import { query } from "@/lib/db";
import { ledgerBase } from "@/lib/tally/ledger-family";
import { billWise, type BillLine, type BillWise, type OtherLine, type PartyLine } from "@/lib/tally/bill-wise-core";

export * from "@/lib/tally/bill-wise-core";

/** The parties whose payments are followed bill by bill (their "Payment Details" sheet): their ledger name without year. */
export const BILL_WISE_PARTIES = ["reliance retail ltd", "reliance retail limited", "avenue supermarts ltd", "shubham k mart pvt ltd"];
export const hasBillWise = (tallyName: string | null) => !!tallyName && BILL_WISE_PARTIES.includes(ledgerBase(tallyName));

/** Bill-wise payments across the party's Tally ledgers [ledgers] (all of its years / Fresh / Ghee), read from the copy. */
export async function loadBillWise(ledgers: string[]): Promise<BillWise> {
  const [party, allocations, closings] = await Promise.all([
    query<{ vid: string; line: number; ledger: string; amount: number; date: string; type: string; number: string | null }>(
      `select e.voucher_id::text as vid, e.line, e.ledger, e.amount::float8 as amount, to_char(v.date, 'YYYY-MM-DD') as date,
              v.type, v.number
         from tally_voucher_entry e join tally_voucher v on v.id = e.voucher_id
        where e.ledger = any($1)`,
      [ledgers],
    ),
    query<BillLine>(
      `select voucher_id::text as vid, line, ledger, name, type, amount::float8 as amount, side
         from tally_voucher_bill where ledger = any($1)`,
      [ledgers],
    ),
    query<{ name: string; closing: number }>(`select name, closing::float8 as closing from tally_ledger where name = any($1)`, [ledgers]),
  ]);
  const vids = [...new Set(party.map((p) => p.vid))];
  const others = vids.length
    ? await query<OtherLine>(
        `select voucher_id::text as vid, line, ledger, amount::float8 as amount
           from tally_voucher_entry where voucher_id = any($1::bigint[]) and not (ledger = any($2))`,
        [vids, ledgers],
      )
    : [];
  return billWise(party as PartyLine[], allocations, others, new Map(closings.map((c) => [c.name, c.closing])));
}
