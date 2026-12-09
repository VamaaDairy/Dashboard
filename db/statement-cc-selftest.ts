/**
 * Self-test: outstanding statements are copied to the party's sales contact and that person's sales head (their
 * reporting manager), only when they have an email; never to the party's own address twice; in test mode nobody is
 * copied (it all goes to the test recipient). Also checks the Graph message carries the CC list. Local database only;
 * removes what it makes and puts test mode back as it was.
 *
 *   npx tsx db/statement-cc-selftest.ts
 */
import assert from "node:assert/strict";
import { config } from "dotenv";
config({ path: ".env.local" });
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local database only.");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require("node:module"); const p = require.resolve("server-only");
require.cache[p] = new m.Module(p); require.cache[p].loaded = true; require.cache[p].exports = {};

(async () => {
  const { one, query, pool } = await import("@/lib/db");
  const { salesCopies, resolveRecipient } = await import("@/lib/outstandings/statement");
  const { sendMail } = await import("@/lib/outstandings/graph");
  const tag = `cc${Date.now().toString().slice(-6)}`;
  const LEDGER = `Selftest Party ${tag}`;
  const NO_STAFF = `Selftest Party B ${tag}`;
  const staff: string[] = [];
  const firms: string[] = [];
  const mode = (await one<{ test_mode: boolean }>(`select test_mode from os_setting where id = 1`))?.test_mode ?? true;
  const addStaff = async (name: string, email: string | null, manager: string | null) => {
    const r = await one<{ uid: string }>(
      `insert into fp_staff (uid, first_name, country_code, designation_uid, firm_uid, email, reporting_manager_uid, active)
       select gen_random_uuid(), $1, country_code, designation_uid, firm_uid, $2, $3, 1 from fp_staff limit 1 returning uid`,
      [name, email, manager],
    );
    staff.push(r!.uid);
    return r!.uid;
  };
  const addFirm = async (ledger: string, contact: string | null) => {
    const r = await one<{ uid: string }>(
      `insert into fp_firm (uid, name, firm_code, country_code, active, parents, sales_report_mapping, tally_name, sales_contact_uid)
       select gen_random_uuid(), $1, $2, country_code, 1, parents, sales_report_mapping, $3, $4 from fp_firm limit 1 returning uid`,
      [`${ledger} store`, `ST${firms.length}${tag}`, ledger, contact],
    );
    firms.push(r!.uid);
  };
  try {
    const head = await addStaff("Head", "head@example.com", null);
    const officer = await addStaff("Officer", " officer@example.com ", head);
    const noMail = await addStaff("No mail", null, head);
    const party = "party@example.com";
    await addFirm(LEDGER, officer);
    await addFirm(LEDGER, noMail); // a second store on the same ledger: its officer has no email, the head is the same
    await addFirm(NO_STAFF, null);

    // the sales contact and their head, each once, trimmed; nobody without an email
    assert.deepEqual(await salesCopies(LEDGER, party), ["officer@example.com", "head@example.com"]);
    // the party's own address is not copied again
    assert.deepEqual(await salesCopies(LEDGER, "HEAD@example.com"), ["officer@example.com"]);
    // no sales contact: no copy, and nothing fails
    assert.deepEqual(await salesCopies(NO_STAFF, party), []);
    assert.deepEqual(await salesCopies("No such ledger", party), []);

    await query(`insert into os_recipient (ledger_name, email) values ($1, $2), ($3, $2)`, [LEDGER, party, NO_STAFF]);
    // test mode: shown who would be copied, nobody actually copied
    await query(`update os_setting set test_mode = true where id = 1`);
    let r = await resolveRecipient(LEDGER);
    assert.equal(r.testMode, true);
    assert.deepEqual(r.cc, ["officer@example.com", "head@example.com"]);
    assert.deepEqual(r.actualCc, []);
    // live: the party, copied to both
    await query(`update os_setting set test_mode = false where id = 1`);
    r = await resolveRecipient(LEDGER);
    assert.equal(r.actual, party);
    assert.deepEqual(r.actualCc, ["officer@example.com", "head@example.com"]);
    r = await resolveRecipient(NO_STAFF);
    assert.equal(r.actual, party);
    assert.deepEqual(r.actualCc, []);

    // the Graph message: ccRecipients only when there is someone to copy
    process.env.GRAPH_TENANT_ID ??= "t"; process.env.GRAPH_CLIENT_ID ??= "c"; process.env.GRAPH_CLIENT_SECRET ??= "s"; process.env.GRAPH_SENDER_EMAIL ??= "accounts@example.com";
    const sent: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).includes("oauth2")) return new Response(JSON.stringify({ access_token: "x", expires_in: 3600 }), { status: 200 });
      sent.push(JSON.parse(String(init?.body)).message);
      return new Response(null, { status: 202 });
    }) as typeof fetch;
    await sendMail({ to: party, cc: ["officer@example.com", "head@example.com"], subject: "s", html: "<p>h</p>" });
    await sendMail({ to: party, cc: [], subject: "s", html: "<p>h</p>" });
    assert.deepEqual(sent[0].ccRecipients, [{ emailAddress: { address: "officer@example.com" } }, { emailAddress: { address: "head@example.com" } }]);
    assert.equal("ccRecipients" in sent[1], false);
    console.log("statement cc selftest: all passed");
  } finally {
    await query(`update os_setting set test_mode = $1 where id = 1`, [mode]);
    await query(`delete from os_recipient where ledger_name = any($1::text[])`, [[LEDGER, NO_STAFF]]);
    await query(`delete from fp_firm where uid = any($1::uuid[])`, [firms]);
    await query(`delete from fp_staff where uid = any($1::uuid[])`, [staff]);
    await pool.end();
  }
})().catch((e) => { console.error(e); process.exit(1); });
