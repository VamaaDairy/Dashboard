/**
 * Self-test for what a sales officer records at check-out (Salesforce app): the outlet's response, a remark, the next
 * order it expects and any complaint, and that the day's summaries (the app's Activity, the Dashboard's day) show them.
 * Runs on the local database with its first staff member and customer, and removes its visits at the end.
 *
 *   npx tsx db/visit-response-selftest.ts
 */
import assert from "node:assert/strict";
import { config } from "dotenv";
config({ path: ".env.local" });
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local database only.");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require("node:module"); const p = require.resolve("server-only");
require.cache[p] = new m.Module(p); require.cache[p].loaded = true; require.cache[p].exports = {};

(async () => {
  const { query, one, pool } = await import("@/lib/db");
  const { checkOut, activity, isOutcome } = await import("@/lib/salesforce");
  const { salesDay } = await import("@/lib/salesforce/profile");
  const staff = (await one<{ uid: string }>(`select uid from fp_staff order by uid limit 1`))!.uid;
  const firm = (await one<{ uid: string }>(`select uid from fp_firm order by uid limit 1`))!.uid;
  const today = (await one<{ d: string }>(`select (now() at time zone 'Asia/Kolkata')::date::text as d`))!.d;
  const ids: number[] = [];
  const open = async () => {
    const v = await one<{ id: number }>(
      `insert into sf_visit (staff_uid, firm_uid, work_date, in_lat, in_lng, verified, notes) values ($1, $2, $3, 21.25, 81.63, true, 'selftest') returning id`,
      [staff, firm, today],
    );
    ids.push(v!.id);
    return v!.id;
  };
  const login = { staffUid: staff } as Parameters<typeof checkOut>[0];
  const shift = (days: number) => { const x = new Date(`${today}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + days); return x.toISOString().slice(0, 10); };
  try {
    assert.ok(isOutcome("stock_available") && isOutcome("not_interested") && isOutcome("follow_up") && !isOutcome("maybe"));

    // already has stock, ordering again in 3 days for about 4,500, with a remark and a complaint
    const a = await open();
    assert.deepEqual(await checkOut(login, {
      visitId: a, lat: null, lng: null, outcome: "stock_available", notes: "  Has 3 crates left ",
      nextOrderOn: shift(3), nextOrderValue: 4500, complaint: "Two leaking dahi cups",
    }), { ok: true });
    const row = await one<Record<string, unknown>>(`select outcome, notes, next_order_on::text as on, next_order_value::float as value, complaint, check_out_at is not null as out from sf_visit where id = $1`, [a]);
    assert.deepEqual(row, { outcome: "stock_available", notes: "Has 3 crates left", on: shift(3), value: 4500, complaint: "Two leaking dahi cups", out: true });

    // a bad next order is refused and the visit stays open
    const b = await open();
    assert.equal((await checkOut(login, { visitId: b, lat: null, lng: null, outcome: "not_interested", nextOrderOn: shift(-1) })).ok, false, "date in the past");
    assert.equal((await checkOut(login, { visitId: b, lat: null, lng: null, outcome: "not_interested", nextOrderOn: shift(91) })).ok, false, "over 90 days");
    assert.equal((await checkOut(login, { visitId: b, lat: null, lng: null, outcome: "not_interested", nextOrderValue: -5 })).ok, false, "negative value");
    assert.equal((await checkOut(login, { visitId: b, lat: null, lng: null, outcome: "order" })).ok, false, "order taken needs a booked order");
    // not interested, nothing else: the extras stay empty
    assert.deepEqual(await checkOut(login, { visitId: b, lat: null, lng: null, outcome: "not_interested", nextOrderOn: "", nextOrderValue: "", complaint: "  " }), { ok: true });
    const rb = await one<Record<string, unknown>>(`select outcome, next_order_on, next_order_value, complaint from sf_visit where id = $1`, [b]);
    assert.deepEqual(rb, { outcome: "not_interested", next_order_on: null, next_order_value: null, complaint: null });

    // the app's Activity: responses counted, the expected order and the complaint
    const day = (await activity(staff, 1))[0];
    assert.equal(day.date, today);
    assert.equal(day.responses.stock_available, 1);
    assert.equal(day.responses.not_interested, 1);
    assert.equal(day.projected, 1);
    assert.equal(day.projectedValue, 4500);
    assert.equal(day.complaints, 1);

    // the Dashboard's day: every visit with what the outlet said
    const sd = await salesDay(staff, today, true);
    const va = sd.visits.find((v) => v.id === a)!;
    assert.equal(va.outcome, "stock_available");
    assert.equal(va.notes, "Has 3 crates left");
    assert.equal(va.nextOrderOn, shift(3));
    assert.equal(va.nextOrderValue, 4500);
    assert.equal(va.complaint, "Two leaking dahi cups");
    assert.equal(va.firm, firm);
    console.log("visit response selftest: all passed");
  } finally {
    if (ids.length) await query(`delete from sf_visit where id = any($1::int[])`, [ids]);
    await pool.end();
  }
})().catch((e) => { console.error(e); process.exit(1); });
