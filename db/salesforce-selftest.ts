/**
 * Self-test of the sales team's targets and day view (src/lib/salesforce/targets.ts, profile.ts, db/136) and the
 * sales-team sign-up rule: a target set, copied and logged; a distributor order counted once whoever placed it, split by
 * who placed it; retailer orders apart; cancelled orders out; a manager's team total; the day's parties with visit,
 * order and placed-by; a sales officer's number refused at employee sign-up, and a sign-up not approvable into a sales
 * record. Local database only; it removes what it makes.
 *
 *   DATABASE_URL=postgres://localhost:5432/costing_erp npx tsx db/salesforce-selftest.ts
 */
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("Local database only.");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const m = require("node:module"); const p = require.resolve("server-only");
require.cache[p] = new m.Module(p); require.cache[p].loaded = true; require.cache[p].exports = {};
let failures = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failures++; };

let lastSms = "";
const log = console.log;
console.log = (...a: unknown[]) => { const t = a.map(String).join(" "); if (t.startsWith("[sms:dev]")) lastSms = t; else log(...a); };
const codeFromSms = () => /\b(\d{6})\b(?!.*\b\d{6}\b)/.exec(lastSms.split(": ").slice(1).join(": "))?.[1] ?? "";

(async () => {
  const { one, query, pool } = await import("@/lib/db");
  const { setTarget, copyTargets, salesTree, achievement, monthStart, targetLog } = await import("@/lib/salesforce/targets");
  const { salesDay, partyState } = await import("@/lib/salesforce/profile");
  const { sendEmployeeOtp, verifyEmployee } = await import("@/lib/employee");
  const { approveSignup } = await import("@/lib/employee/admin");

  const tag = String(Date.now()).slice(-6);
  const made = { staff: [] as string[], firms: [] as string[], orders: [] as string[], desig: null as string | null, signups: [] as number[], phones: [] as string[] };
  const company = (await one<{ uid: string }>(`select uid from fp_firm order by created_at nulls last limit 1`))!;
  // the Distributor and Retailer channels, made for the test when this database has none
  const madeChannels: string[] = [];
  const channel = async (code: string, level: number) => {
    const have = await one<{ uid: string }>(`select uid from fp_channel where upper(channel_code) = $1`, [code]);
    if (have) return have;
    const c = (await one<{ uid: string }>(`insert into fp_channel (channel, channel_code, auto_accept, level) values ($1, $2, 0, $3) returning uid`, [`SELFTEST ${code}`, code, level]))!;
    madeChannels.push(c.uid);
    return c;
  };
  const db = await channel("DB", 3);
  const rt = await channel("RT", 4);
  const month = monthStart(null);
  const prev = (() => { const [y, mo] = month.split("-").map(Number); return mo === 1 ? `${y - 1}-12-01` : `${y}-${String(mo - 1).padStart(2, "0")}-01`; })();

  try {
    made.desig = (await one<{ uid: string }>(
      `insert into fp_designation (designation, designation_code, department, full_access, active, sales) values ($1, $2, 'Sales', 0, 1, 1) returning uid`,
      [`SELFTEST CHAMPION ${tag}`, `STC${tag}`],
    ))!.uid;
    const plain = (await one<{ uid: string }>(
      `insert into fp_designation (designation, designation_code, department, full_access, active, sales) values ($1, $2, 'Office', 0, 1, 0) returning uid`,
      [`SELFTEST CLERK ${tag}`, `STK${tag}`],
    ))!.uid;
    const staff = async (name: string, manager: string | null, phone: string, desig = made.desig!) => {
      const uid = (await one<{ uid: string }>(
        `insert into fp_staff (first_name, last_name, country_code, designation_uid, firm_uid, active, phone, reporting_manager_uid) values ($1, 'Selftest', 91, $2, $3, 1, $4, $5) returning uid`,
        [name, desig, company.uid, phone, manager],
      ))!.uid;
      made.staff.push(uid); made.phones.push(phone);
      return uid;
    };
    const mgr = await staff("Manager", null, `70${tag}01`);
    const so1 = await staff("Officer A", mgr, `70${tag}02`);
    const so2 = await staff("Officer B", mgr, `70${tag}03`);
    const clerk = await staff("Clerk", null, `70${tag}04`, plain);

    const firm = async (name: string, channel: string, officer: string, parent: string | null = null) => {
      const uid = (await one<{ uid: string }>(
        `insert into fp_firm (name, firm_code, country_code, active, parents, sales_report_mapping, channel_uid, sales_contact_uid, parent_firm_uid, latitude, longitude)
         values ($1, $2, 91, 1, '', '', $3, $4, $5, 21.25, 81.63) returning uid`,
        [`${name} ${tag}`, `ST${tag}${made.firms.length}`, channel, officer, parent],
      ))!.uid;
      made.firms.push(uid);
      return uid;
    };
    const d1 = await firm("Selftest Dist One", db.uid, so1);
    const d2 = await firm("Selftest Dist Two", db.uid, so1);
    const d3 = await firm("Selftest Dist Three", db.uid, so2);
    const r1 = await firm("Selftest Retail", rt.uid, so1, d1);

    const order = async (from: string, value: number, appKind: string | null, staffUid: string | null, status = "Pending") => {
      const uid = (await one<{ uid: string }>(
        `insert into fp_booking_order (order_uid, order_type, booking_time, total_item, week_of_month, total_quantity, total_cost, dealer_cost, status, from_firm_uid, app_kind, staff_uid)
         values (gen_random_uuid(), 'Primary', now(), 1, 1, 1, $2, $2, $3, $1, $4, $5) returning uid`,
        [from, value, status, appKind, staffUid],
      ))!.uid;
      made.orders.push(uid);
      // one line, its product taking turns so the product / category cuts have something to split
      const prod = products[made.orders.length % products.length];
      await query(
        `insert into fp_booking_order_item (mrp, selling_price, quantity, stock, total_cost, booking_order_uid, product_uid) values ($1, $1, 2, 0, $2, $3, $4)`,
        [value / 2, value, uid, prod.uid],
      );
      return uid;
    };
    const products = await query<{ uid: string; sku: string }>(`select uid, sku_code as sku from fp_product where active = 1 order by sku_code limit 2`);
    await order(d1, 1000, "distributor", null);          // placed by the distributor in its app
    await order(d2, 2500, "salesman", so1);               // booked by the officer
    await order(d1, 999, "distributor", null, "Cancelled"); // cancelled: never counts
    await order(r1, 400, "retailer", null);                // retailer: tracked, not counted
    await order(d3, 700, "salesman", so2);

    // ---- targets
    await setTarget(so1, prev, 5000, "selftest");
    const copied = await copyTargets(month, "selftest");
    const t1 = await one<{ value: number }>(`select value::float as value from sf_target where staff_uid = $1 and month = $2`, [so1, month]);
    check(copied >= 1 && t1?.value === 5000, `last month's target copied into this month (${copied} copied, ${t1?.value})`);
    await setTarget(so1, month, 6000, "selftest");
    await setTarget(so2, month, 2000, "selftest");
    await setTarget(mgr, month, 1000, "selftest");
    const logRows = await targetLog(so1);
    check(logRows.some((l) => l.old === 5000 && l.new === 6000 && l.actor === "selftest"), "a change is logged with old and new value");
    let threw = false; try { await setTarget(so1, month, -5, "selftest"); } catch { threw = true; }
    check(threw, "a negative target is refused");

    const a1 = await achievement(so1, month);
    check(a1.value === 3500 && a1.orders === 2, `distributor orders count once, whoever placed them (${a1.value} in ${a1.orders})`);
    check(a1.byOfficer === 2500 && a1.byParty === 1000, `split by who placed them (officer ${a1.byOfficer}, distributor ${a1.byParty})`);
    check(a1.retailValue === 400 && a1.retailOrders === 1, `retailer orders tracked apart (${a1.retailValue})`);

    const tree = await salesTree(month);
    const tm = tree.find((x) => x.uid === mgr);
    const t1row = tree.find((x) => x.uid === so1);
    check(!!tm && !!t1row && t1row.depth === tm.depth + 1, "officers sit under their manager in the tree");
    check(tm?.team?.people === 3 && tm.team.target === 9000 && tm.team.value === 4200, `the manager's team total adds everyone under them (${JSON.stringify(tm?.team)})`);
    check(!tree.some((x) => x.uid === clerk), "staff outside the sales team are not in the tree");
    check(t1row?.designation === `SELFTEST CHAMPION ${tag}`, "the designation comes with each person");

    // ---- the day
    await query(`insert into sf_visit (staff_uid, firm_uid, work_date, in_lat, in_lng, distance_m, verified, outcome) values ($1, $2, (now() at time zone 'Asia/Kolkata')::date, 21.25, 81.63, 12, true, 'order')`, [so1, d2]);
    await query(`insert into sf_visit (staff_uid, firm_uid, work_date, in_lat, in_lng, distance_m, verified, outcome, check_out_at) values ($1, $2, (now() at time zone 'Asia/Kolkata')::date, 21.25, 81.63, 900, false, 'no_order', now())`, [so2, d3]).catch(() => null);
    const day = await salesDay(so1, null);
    const p1 = day.parties.find((x) => x.uid === d1), p2 = day.parties.find((x) => x.uid === d2);
    check(day.parties.length === 2 && !day.parties.some((x) => x.uid === r1), "distributors only by default");
    check(p2?.state === "ordered" && p2.visit?.verified === true && p2.orders[0]?.placedBy === "officer", `visited and ordered, booked by the officer (${p2?.state})`);
    check(p1?.state === "ordered_no_visit" && p1.orders[0]?.placedBy === "party", `ordered in its own app without a visit (${p1?.state})`);
    check(day.parties[0].uid === d2, "visited and ordered come first");
    const withR = await salesDay(so1, null, true);
    check(withR.parties.some((x) => x.uid === r1 && x.retail && !!x.parent), "retailers come along when asked, with their distributor");
    check(partyState(true, false) === "visited" && partyState(false, false) === "not_visited", "pin states");

    // ---- sales, every way
    const { salesReport } = await import("@/lib/salesforce/report");
    const { teamDay, plannedRoute } = await import("@/lib/salesforce/profile");
    const today = (await one<{ d: string }>(`select (now() at time zone 'Asia/Kolkata')::date::text as d`))!.d;
    const base = { from: today, to: today, officer: so1 } as const;
    const byDist = await salesReport({ ...base, kind: "distributor" }, "distributor");
    check(byDist.total.value === 3500 && byDist.rows.length === 2, `officer A's distributor sales by distributor (${byDist.total.value} over ${byDist.rows.length})`);
    const byProduct = await salesReport({ ...base, kind: "distributor" }, "product");
    const byCategory = await salesReport({ ...base, kind: "distributor" }, "category");
    const byDay = await salesReport({ ...base, kind: "distributor" }, "day");
    check(byProduct.total.value === 3500 && byCategory.rows.reduce((a, r) => a + r.value, 0) === 3500 && byDay.rows[0]?.value === 3500,
      "the product, category and day cuts add up to the same total");
    const placed = await salesReport({ ...base, kind: "distributor" }, "placedBy");
    check(placed.rows.find((r) => r.key === "officer")?.value === 2500 && placed.rows.find((r) => r.key === "party")?.value === 1000, "the placed-by cut splits officer and party");
    const retail = await salesReport({ ...base, kind: "retailer" }, "distributor");
    check(retail.total.value === 400 && retail.rows[0]?.key === d1, "a retailer's order sits under the distributor that serves it");
    const oneDist = await salesReport({ ...base, kind: "all", firm: d1 }, "retailer");
    check(oneDist.total.value === 1400, `a distributor's filter includes its retailers' orders (${oneDist.total.value})`);
    const everyone = await salesReport({ from: today, to: today, kind: "distributor" }, "officer");
    check(everyone.rows.find((r) => r.key === so1)?.value === 3500 && everyone.rows.find((r) => r.key === so2)?.value === 700, "the officer cut credits each officer once");
    const td = await teamDay(today);
    const a = td.find((x) => x.uid === so1);
    check(!!a && a.visits === 1 && a.verified === 1 && a.distributorsVisited === 1 && a.distributors === 2, `the team's day: visits and distributors covered (${a?.visits}, ${a?.distributorsVisited} of ${a?.distributors})`);
    check(!td.some((x) => x.uid === clerk), "staff outside the sales team are not on the field-activity list");
    const noBeat = await plannedRoute(so1, today);
    check(noBeat.beats.length === 0 && noBeat.stops.length === 0, "no beat, no planned route");

    // ---- sign-up
    await sendEmployeeOtp(`70${tag}02`);
    const r = await verifyEmployee(`70${tag}02`, codeFromSms(), { name: "Someone" }, null);
    check(r.ok, "an active sales officer's number still signs in (not a sign-up)");
    await query(`update fp_staff set active = 0 where uid = $1`, [so2]);
    await sendEmployeeOtp(`70${tag}03`);
    const r2 = await verifyEmployee(`70${tag}03`, codeFromSms(), { name: "Officer B again" }, null);
    check(!r2.ok && /Sales team/.test(r2.ok ? "" : r2.error), `a sales officer's number is refused at employee sign-up (${r2.ok ? "allowed" : r2.error})`);
    const newPhone = `69${tag}09`; made.phones.push(newPhone);
    await sendEmployeeOtp(newPhone);
    const r3 = await verifyEmployee(newPhone, codeFromSms(), { name: "New Joiner" }, null);
    check(r3.ok && "status" in r3 && r3.status === "pending", "any other new number becomes a sign-up request");
    const sid = (await one<{ id: number }>(`select id from emp_signup where phone = $1 and status = 'pending'`, [newPhone]))!.id;
    made.signups.push(sid);
    const refuse = await approveSignup(sid, so1);
    check(!!refuse && /Sales team/.test(refuse), "a sign-up cannot be approved into a sales-team record");
    const okApprove = await approveSignup(sid, clerk);
    check(okApprove === null, "it can be approved into a non-sales record");
    await query(`delete from fp_designation where uid = $1`, [plain]).catch(() => null);
  } finally {
    await query(`delete from emp_session where login_id in (select id from emp_login where staff_uid = any($1::uuid[]))`, [made.staff]).catch(() => null);
    await query(`delete from emp_login where staff_uid = any($1::uuid[])`, [made.staff]).catch(() => null);
    await query(`delete from emp_signup where phone = any($1) or id = any($2)`, [made.phones, made.signups]).catch(() => null);
    await query(`delete from emp_otp where phone = any($1)`, [made.phones]).catch(() => null);
    await query(`delete from fp_booking_order_item where booking_order_uid = any($1::uuid[])`, [made.orders]);
    await query(`delete from fp_booking_order where uid = any($1::uuid[])`, [made.orders]);
    await query(`delete from sf_visit where staff_uid = any($1::uuid[])`, [made.staff]);
    await query(`delete from sf_target_log where staff_uid = any($1::uuid[])`, [made.staff]);
    await query(`delete from sf_target where staff_uid = any($1::uuid[])`, [made.staff]);
    await query(`delete from fp_firm where uid = any($1::uuid[])`, [made.firms]);
    await query(`update fp_staff set reporting_manager_uid = null where uid = any($1::uuid[])`, [made.staff]);
    await query(`delete from fp_staff where uid = any($1::uuid[])`, [made.staff]);
    await query(`delete from fp_designation where designation like $1`, [`SELFTEST % ${tag}`]);
    await query(`delete from fp_channel where uid = any($1::uuid[])`, [madeChannels]);
    await pool.end();
  }
  log(failures ? `\n${failures} FAILED` : "\nAll checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(String(e).slice(0, 800)); process.exit(1); });
