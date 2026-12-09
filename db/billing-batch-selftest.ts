/**
 * Self-test for batch numbers on the day's sales invoices (Sales invoices > Batch numbers): a typed batch goes on its
 * bill line and into the Tally file without an expiry, a blank line stays on Primary Batch with its expiry, the same
 * batch can go on several bills at once, and blank or "Primary Batch" clears it. Runs on the local database, on a
 * delivery day far in the future, and removes its rows at the end.
 *
 *   npx tsx --conditions=react-server db/billing-batch-selftest.ts
 */
import assert from "node:assert/strict";
import { config } from "dotenv";
config({ path: ".env.local" });
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local database only.");

const DAY = "2099-01-02";

(async () => {
  const { query, pool } = await import("@/lib/db");
  const { dayBatches, saveBatches } = await import("@/lib/route-orders/data");
  const { withBatches, PRIMARY_BATCH } = await import("@/lib/route-orders/calc");
  const { tallyXml } = await import("@/lib/route-orders/tally-xml");
  const clean = () => query(`delete from route_order_batch where delivery_date = $1`, [DAY]);
  await clean();
  try {
    const line = (item: string, sku: string) => ({
      sku, name: item, item, ledger: "Milk Sales", unit: "CRT", gst: 0, qty: 2, rate: 720, amount: 1440, pieces: 48, stockId: null, shelfDays: 3, batch: null, expiry: null,
    });
    const bill = (key: string) => ({
      key, partyId: 1, partyName: key, ledger: "Test Party", routeName: "Raipur-1", channel: "GT", state: "Chhattisgarh", interstate: false, isMfs: false, part: null,
      buyer: { address: null, gstin: null, pincode: null }, consignee: null, lines: [line("Milk A", "1003"), line("Dahi B", "1013")], orderUids: [], issues: [], warnings: [],
      taxable: 2880, cgst: 0, sgst: 0, igst: 0, roundoff: 0, total: 2880,
    });

    // one line, then the same product on two bills at once
    assert.deepEqual(await saveBatches(DAY, [{ key: "party:1", item: "Milk A" }], " ar08lid ", "selftest"), { ok: true });
    assert.deepEqual(await saveBatches(DAY, [{ key: "party:1", item: "Dahi B" }, { key: "party:2", item: "Dahi B" }], "AA08LIN", "selftest"), { ok: true });
    let m = await dayBatches(DAY);
    assert.equal(m.get("party:1")?.get("Milk A"), "ar08lid", "trimmed, kept as typed");
    assert.equal(m.get("party:2")?.get("Dahi B"), "AA08LIN");
    assert.equal(m.get("party:2")?.get("Milk A"), undefined);

    // on the bill: typed batch without expiry, the rest on Primary Batch with the shelf life after the bill date
    const b2 = withBatches(bill("party:2"), "2099-01-01", m.get("party:2"));
    assert.equal(b2.lines[0].batch, PRIMARY_BATCH);
    assert.equal(b2.lines[0].expiry, "2099-01-04");
    assert.equal(b2.lines[1].batch, "AA08LIN");
    assert.equal(b2.lines[1].expiry, null);
    assert.equal(b2.total, 2880, "totals unchanged");

    // into the Tally file
    const xml = tallyXml([{ ...b2, voucherNo: "VD/98-99/1", voucherDate: "2099-01-01" }]);
    assert.match(xml, /<BATCHNAME>AA08LIN<\/BATCHNAME>\s*<AMOUNT>/, "named batch, no expiry");
    assert.match(xml, /<BATCHNAME>Primary Batch<\/BATCHNAME>\s*<EXPIRYDATE>/, "primary batch keeps its expiry");

    // blank and "Primary Batch" clear it; a long one is refused
    assert.deepEqual(await saveBatches(DAY, [{ key: "party:1", item: "Milk A" }], "", "selftest"), { ok: true });
    assert.deepEqual(await saveBatches(DAY, [{ key: "party:2", item: "Dahi B" }], "primary batch", "selftest"), { ok: true });
    m = await dayBatches(DAY);
    assert.equal(m.get("party:1")?.get("Milk A"), undefined);
    assert.equal(m.get("party:2")?.get("Dahi B"), undefined);
    assert.equal(m.get("party:1")?.get("Dahi B"), "AA08LIN");
    assert.equal((await saveBatches(DAY, [{ key: "party:1", item: "Milk A" }], "X".repeat(51), "selftest")).ok, false);

    // a bill with no batches at all is all Primary Batch
    const b3 = withBatches(bill("party:3"), "2099-01-01", m.get("party:3"));
    assert.ok(b3.lines.every((l) => l.batch === PRIMARY_BATCH && l.expiry));
    console.log("billing batch selftest: all passed");
  } finally {
    await clean();
    await pool.end();
  }
})().catch((e) => { console.error(e); process.exit(1); });
