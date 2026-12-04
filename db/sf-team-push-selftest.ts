/**
 * Self-test: a sales officer signed in on the Salesforce app's Sales team side (a dist_login of kind salesman) gets
 * the officer's notifications (notifyStaff), and never the distributors' / retailers' broadcasts. Local database only;
 * everything it adds is removed.
 *
 *   npx tsx --env-file=.env.local db/sf-team-push-selftest.ts
 */
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local database only.");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require("node:module"); const p = require.resolve("server-only");
require.cache[p] = new m.Module(p); require.cache[p].loaded = true; require.cache[p].exports = {};
let failures = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failures++; };

(async () => {
  const { one, query, pool } = await import("@/lib/db");
  const { registerDevice, liveTokens } = await import("@/lib/push");
  const staff = await one<{ uid: string }>(`select uid from fp_staff limit 1`);
  const dl = await one<{ id: number }>(`select id from dist_login where kind = 'distributor' and active limit 1`);
  if (!staff || !dl) throw new Error("needs a staff member and an active distributor login locally");
  // a Sales team sign-in for that officer, made for the test
  const sm = (await one<{ id: number; staff: string }>(
    `insert into dist_login (kind, staff_uid, phone, pin_hash) values ('salesman', $1, '6000000099', 'x') returning id, staff_uid as staff`, [staff.uid]))!;
  const sTok = `selftest-sm-${Date.now()}`, dTok = `selftest-db-${Date.now()}`;
  const phoneS = "x".repeat(30) + "sm", phoneD = "x".repeat(30) + "db";
  try {
    await query(`insert into dist_session (token, login_id) values ($1, $2), ($3, $4)`, [sTok, sm.id, dTok, dl.id]);
    await registerDevice("distributor", sm.id, sTok, phoneS, "android");
    await registerDevice("distributor", dl.id, dTok, phoneD, "android");
    const officer = await liveTokens("distributor", sm.id, "salesman");
    check(officer.includes(phoneS), "the officer's Sales team phone is reached as a salesman");
    const team = await query<{ id: number }>(`select id from dist_login where staff_uid = $1 and kind = 'salesman' and active`, [sm.staff]);
    check(team.some((t) => t.id === sm.id), "notifyStaff finds the officer's Sales team sign-in by their staff uid");
    const all = await liveTokens("distributor", null);
    check(all.includes(phoneD) && !all.includes(phoneS), "a broadcast to every partner reaches the distributor, not the officer");
    const dists = await liveTokens("distributor", null, "distributor");
    check(dists.includes(phoneD) && !dists.includes(phoneS), "\"all distributors\" leaves the officer out");
    check(!(await liveTokens("distributor", sm.id)).includes(phoneS), "a partner message to that login id (no kind) is not sent to the officer");
  } finally {
    await query(`delete from push_device where token = any($1)`, [[phoneS, phoneD]]);
    await query(`delete from dist_session where token = any($1)`, [[sTok, dTok]]);
    await query(`delete from dist_login where id = $1`, [sm.id]);
    await pool.end();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nAll checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(String(e).slice(0, 500)); process.exit(1); });
