/**
 * Self-test for the Tally copy (src/lib/tally/sync.ts) against a stand-in Tally: the first copy, then only changes,
 * edits / new / deleted / cancelled vouchers, and Tally closed (ledger, vouchers and Outstandings from the copy).
 * Local database only; clears the copy before and after.
 *
 *   npx tsx --require <server-only stub> db/tally-sync-selftest.ts
 */
import http from "node:http";
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local only");
const P = "ZZ Sync Party";
const d = new Date(); const ymd = (x: Date) => `${x.getFullYear()}${String(x.getMonth() + 1).padStart(2, "0")}${String(x.getDate()).padStart(2, "0")}`;
const old = new Date(d.getFullYear(), d.getMonth() - 2, 10);
type V = { id: number; alter: number; date: Date; type: string; no: string; amt: number; cancelled?: boolean };
const T = { up: true, altVch: 100, altMst: 50, vouchers: [
  { id: 1, alter: 10, date: old, type: "Sales", no: "VD/1", amt: 1000 },
  { id: 2, alter: 20, date: d, type: "Sales", no: "VD/2", amt: 500 },
  { id: 3, alter: 30, date: d, type: "Receipt", no: "R/3", amt: -700 },
] as V[], closing: 800 };
const vx = (v: V) => `<VOUCHER VCHTYPE="${v.type}"><DATE TYPE="Date">${ymd(v.date)}</DATE><GUID>g${v.id}</GUID><ALTERID> ${v.alter}</ALTERID><VOUCHERTYPENAME>${v.type}</VOUCHERTYPENAME><VOUCHERNUMBER>${v.no}</VOUCHERNUMBER><MASTERID> ${v.id}</MASTERID><NARRATION>n${v.id}</NARRATION><ISCANCELLED>${v.cancelled ? "Yes" : "No"}</ISCANCELLED>
${v.type === "Sales" ? `<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Gaia Dahi</STOCKITEMNAME><RATE>10/PCS</RATE><AMOUNT>${v.amt}</AMOUNT><BILLEDQTY> ${v.amt / 10} PCS</BILLEDQTY><BATCHALLOCATIONS.LIST><BATCHNAME>B${v.id}</BATCHNAME></BATCHALLOCATIONS.LIST><ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>Dahi Sales</LEDGERNAME><AMOUNT>${v.amt}</AMOUNT></ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>` : ""}
<ALLLEDGERENTRIES.LIST><LEDGERNAME>${P}</LEDGERNAME><AMOUNT>${-v.amt}</AMOUNT><BILLALLOCATIONS.LIST><NAME>${v.type === "Sales" ? v.no : "VD/1"}</NAME><BILLTYPE>${v.type === "Sales" ? "New Ref" : "Agst Ref"}</BILLTYPE><AMOUNT>${-v.amt}</AMOUNT></BILLALLOCATIONS.LIST></ALLLEDGERENTRIES.LIST>
<ALLLEDGERENTRIES.LIST><LEDGERNAME>${v.type === "Sales" ? "Dahi Sales" : "HDFC"}</LEDGERNAME><AMOUNT>${v.amt}</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER>`;
const pd = (s: string) => { const m = /(\d+)-(\w{3})-(\d{4})/.exec(s)!; return new Date(Number(m[3]), ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"].indexOf(m[2]), Number(m[1])); };
const env = (b: string) => `<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><COLLECTION>${b}</COLLECTION></DATA></BODY></ENVELOPE>`;
function answer(b: string) {
  if (b.includes("<ID>GaiaCo</ID>")) return env(`<COMPANY NAME="Vamaa Dairy Private Limited 22-23 - (from 1-Apr-23)"><ALTVCHID>${T.altVch}</ALTVCHID><ALTMSTID>${T.altMst}</ALTMSTID><BOOKSFROM>${ymd(new Date(d.getFullYear(), d.getMonth() - 4, 1))}</BOOKSFROM></COMPANY>`);
  if (b.includes("<ID>GaiaGroups</ID>")) return env(`<GROUP NAME="Sundry Debtors"><PARENT>Current Assets</PARENT><CLOSINGBALANCE>-${T.closing}</CLOSINGBALANCE></GROUP>`);
  if (b.includes("<ID>GaiaLedgers</ID>")) return env(`<LEDGER NAME="${P}"><PARENT>Sundry Debtors</PARENT><OPENINGBALANCE>0</OPENINGBALANCE><CLOSINGBALANCE>-${T.closing}</CLOSINGBALANCE><CREDITLIMIT>-50000.00</CREDITLIMIT><BILLCREDITPERIOD>15 Days</BILLCREDITPERIOD><INCOMETAXNUMBER>abcde1234f</INCOMETAXNUMBER><LEDGERMOBILE>9000000001</LEDGERMOBILE><LEDMAILINGDETAILS.LIST><ADDRESS.LIST TYPE="String"><ADDRESS>Old Shop</ADDRESS></ADDRESS.LIST><APPLICABLEFROM>20230401</APPLICABLEFROM><MAILINGNAME>Old Name</MAILINGNAME><STATE>Chhattisgarh</STATE><PINCODE>492001</PINCODE></LEDMAILINGDETAILS.LIST><LEDMAILINGDETAILS.LIST><ADDRESS.LIST TYPE="String"><ADDRESS>12, Station Road</ADDRESS><ADDRESS>Near Bus Stand</ADDRESS></ADDRESS.LIST><APPLICABLEFROM>20250401</APPLICABLEFROM><MAILINGNAME>Amit Kirana &amp; Sons</MAILINGNAME><STATE>Chhattisgarh</STATE><PINCODE>492009</PINCODE><COUNTRY>India</COUNTRY></LEDMAILINGDETAILS.LIST></LEDGER><LEDGER NAME="Dahi Sales"><PARENT>Sales Accounts</PARENT><CLOSINGBALANCE>1500</CLOSINGBALANCE></LEDGER>`);
  const from = pd(/<SVFROMDATE[^>]*>([^<]+)/.exec(b)?.[1] ?? "1-Jan-2000"), to = pd(/<SVTODATE[^>]*>([^<]+)/.exec(b)?.[1] ?? "31-Dec-2099");
  const inRange = T.vouchers.filter((v) => v.date >= from && v.date <= to);
  const since = /\$AlterId &gt; (\d+)/.exec(b);
  if (b.includes("<ID>GaiaVchIds</ID>")) return env(inRange.map((v) => `<VOUCHER><MASTERID>${v.id}</MASTERID><ISCANCELLED>${v.cancelled ? "Yes" : "No"}</ISCANCELLED></VOUCHER>`).join(""));
  if (b.includes("<ID>GaiaVch</ID>")) return env(inRange.filter((v) => !since || v.alter > Number(since[1])).map(vx).join(""));
  return env("");
}
let failed = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };
(async () => {
  const server = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { if (!T.up) { req.socket.destroy(); return; } res.writeHead(200); res.end(answer(b)); }); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.TALLY_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const { query, one } = await import("../src/lib/db");
  const reset = async () => { await query(`delete from tally_voucher`); await query(`delete from tally_ledger`); await query(`delete from tally_group`); await query(`update tally_sync set alt_vch_id=0, alt_mst_id=0, vch_alter_id=0, backfill_to=null, books_from=null, check_month=null, filled_from=null, masters_at=null, last_ok=null, last_change=null, last_error=null, last_error_at=null`); };
  await reset();
  const { runTallySync } = await import("../src/lib/tally/sync");
  const { distLedger } = await import("../src/lib/distributor/ledger");
  try {
    let r = await runTallySync();
    for (let i = 0; i < 40 && (r.backfillTo || r.error); i++) r = await runTallySync();
    check(!r.error && !r.backfillTo, `first copy reaches the start of the books (${r.error ?? "ok"})`);
    const n = await one<{ n: number; e: number; i: number; b: number }>(`select (select count(*) from tally_voucher)::int n, (select count(*) from tally_voucher_entry)::int e, (select count(*) from tally_voucher_item)::int i, (select count(*) from tally_voucher_bill)::int b`);
    check(n?.n === 3 && n.e === 6 && n.i === 2 && n.b === 3, `3 vouchers with 6 lines, 2 items, 3 bills copied (${JSON.stringify(n)})`);
    let L = await distLedger(P, 3);
    check(!!L && L.entries.length === 3 && L.closing === 800 && L.opening === 0, `ledger from the copy: 3 entries, opening 0, closing 800 (${L?.entries.length}, ${L?.opening}, ${L?.closing})`);
    check(!!L?.entries.find((e) => e.voucher?.number === "VD/2")?.voucher?.items[0]?.batch, "a bill opens with its items and batch");
    const bill = await one<{ mailing_name: string; address: string; state: string; pincode: string; pan: string; mobile: string; credit_limit: number; credit_days: string }>(
      `select mailing_name, address, state, pincode, pan, mobile, credit_limit::float as credit_limit, credit_days from tally_ledger where parent = 'Sundry Debtors' limit 1`);
    check(bill?.mailing_name === "Amit Kirana & Sons" && bill.address === "12, Station Road, Near Bus Stand" && bill.pincode === "492009" && bill.state === "Chhattisgarh",
      `the ledger's billing name and address come from its latest mailing details (${bill?.mailing_name}, ${bill?.address}, ${bill?.pincode})`);
    check(bill?.credit_limit === 50000 && bill.credit_days === "15 days" && bill.pan === "ABCDE1234F" && bill.mobile === "9000000001",
      `credit limit, credit days, PAN and mobile from Tally (${bill?.credit_limit}, ${bill?.credit_days}, ${bill?.pan})`);
    check(L?.entries.find((e) => e.voucher?.number === "R/3")?.voucher?.bills[0]?.name === "VD/1", "a payment shows the bill it was set against");
    const all = await distLedger(P, 0);
    check(!!all && all.entries.length === 3 && !all.partial && all.opening === 0 && all.closing === 800, `all time: every voucher since the start of the books (${all?.entries.length}, partial ${all?.partial})`);
    // a re-fill (as after the voucher details) starts again from today: the older part of the copy still counts
    await query(`update tally_sync set backfill_to = '2099-12-31'`);
    const during = await distLedger(P, 3);
    check(!!during && during.entries.length === 3 && !!during.entries[0].voucher, "while the copy is re-filled, the ledger still reads the copy");
    await query(`update tally_sync set backfill_to = null`);

    // an edit, a new voucher and a deletion in Tally
    T.vouchers[1].amt = 600; T.vouchers[1].alter = 101;
    T.vouchers.push({ id: 4, alter: 102, date: d, type: "Sales", no: "VD/4", amt: 250 });
    T.vouchers = T.vouchers.filter((v) => v.id !== 3);
    T.altVch = 103; T.closing = 1850;
    r = await runTallySync();
    check(r.changed === 2 && r.deleted === 1, `next run copies only the 2 changed and drops the deleted one (changed ${r.changed}, deleted ${r.deleted})`);
    L = await distLedger(P, 3);
    check(!!L && L.entries.length === 3 && L.closing === 1850 && L.entries.some((e) => e.debit === 600) && !L.entries.some((e) => e.voucher?.number === "R/3"), "ledger follows: edited amount, new bill, no deleted payment");
    r = await runTallySync();
    check(!r.changed && !r.deleted, `nothing changed in Tally: nothing copied (${r.changed}, ${r.deleted})`);

    // an old voucher (two months back) edited in Tally: found by the round of older months
    T.vouchers[0].amt = 1100; T.vouchers[0].alter = 104; T.altVch = 104;
    for (let i = 0; i < 6; i++) await runTallySync();
    const old1 = await one<{ amount: string }>(`select amount from tally_voucher_entry where voucher_id = 1 and ledger = $1`, [P]);
    check(Number(old1?.amount) === -1100, `an edit to an old voucher reaches the copy in the round of older months (${old1?.amount})`);

    // cancelled in Tally (two months back: also found by the round)
    T.vouchers[0].cancelled = true; T.vouchers[0].alter = 105; T.altVch = 105;
    for (let i = 0; i < 6; i++) r = await runTallySync();
    check(!(await one(`select 1 from tally_voucher where id = 1`)), "a voucher cancelled in Tally leaves the copy");

    // Tally closed
    T.up = false;
    r = await runTallySync();
    check(r.skipped === "tally-off", "Tally closed: the run stops after the counters");
    L = await distLedger(P, 3);
    check(!!L && L.entries.length === 2 && L.entries.every((e) => !!e.voucher), "Tally closed: the ledger and its vouchers still show from the copy");
    const { getTree } = await import("../src/lib/outstandings/tally");
    const tree = await getTree(true);
    check(tree.ledgers.some((l) => l.name === P && l.balance === 1850), "Tally closed: Outstandings shows the copy's balances");
  } finally {
    await reset();
    server.close();
  }
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
