import "server-only";
import { one, query, tx } from "@/lib/db";

/**
 * The sales team as a tree (fp_staff.reporting_manager_uid) with each person's monthly target and what they achieved.
 *
 * Achieved (what counts toward the target): the month's orders, not cancelled or rejected, from a non-retail customer
 * (distributor, super stockist ...) whose sales officer is this person, or that this person booked themselves - each order
 * once, whoever placed it; split by who placed it. Retailer orders are tracked apart (sub-orders) and never count.
 */

/** Someone in the sales team: a sales designation, a sales-officer login, or a beat of their own. */
export const IS_SALES = (s: string) => `(
  coalesce((select d.sales from fp_designation d where d.uid = ${s}.designation_uid), 0) = 1
  or exists (select 1 from dist_login dl where dl.staff_uid = ${s}.uid and dl.kind = 'salesman' and dl.active)
  or exists (select 1 from fp_beat b where b.staff_uid = ${s}.uid and coalesce(b.status, 1) <> 0)
  or exists (select 1 from fp_staff_beat sb where sb.staff_uid = ${s}.uid and sb.unassigned_date is null and coalesce(sb.status, 1) <> 0))`;

const NAME = (a: string) => `trim(concat_ws(' ', ${a}.first_name, ${a}.last_name))`;
const LIVE = `lower(coalesce(b.status, '')) not in ('cancelled', 'rejected')`;
const RETAIL_FIRM = (f: string) => `exists (select 1 from fp_channel ch where ch.uid = ${f}.channel_uid and upper(ch.channel_code) = 'RT')`;

/** "2026-12" or "2026-12-01" -> "2026-12-01"; anything else -> this month (IST). */
export function monthStart(m: string | null | undefined): string {
  const x = /^(\d{4})-(\d{2})/.exec(m ?? "");
  if (x && +x[2] >= 1 && +x[2] <= 12) return `${x[1]}-${x[2]}-01`;
  const now = new Date(Date.now() + 5.5 * 3600_000);
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

export interface Achieved {
  /** distributor orders: counts toward the target */
  value: number;
  orders: number;
  /** of those, booked by the officer in the Salesforce app */
  byOfficer: number;
  /** of those, placed by the distributor in its own app (or by the office) */
  byParty: number;
  /** retailer orders under them: tracked, not counted */
  retailValue: number;
  retailOrders: number;
}

const ZERO: Achieved = { value: 0, orders: 0, byOfficer: 0, byParty: 0, retailValue: 0, retailOrders: 0 };

/** Orders credited to each of these people in [from, to) - see the rule at the top. */
async function achievedFor(staff: string[], from: string, to: string): Promise<Map<string, Achieved>> {
  if (!staff.length) return new Map();
  const rows = await query<{ staff: string; retail: boolean; officer: boolean; n: number; v: number }>(
    `with o as (
       select b.uid, coalesce(b.total_cost, 0)::float as v, ${RETAIL_FIRM("f")} as retail, b.app_kind = 'salesman' as officer,
              case when b.app_kind = 'salesman' and b.staff_uid is not null then b.staff_uid else f.sales_contact_uid end as staff
         from fp_booking_order b join fp_firm f on f.uid = b.from_firm_uid
        where b.booking_time >= ($2::date::timestamp at time zone 'Asia/Kolkata') and b.booking_time < ($3::date::timestamp at time zone 'Asia/Kolkata')
          and ${LIVE})
     select staff::text, retail, officer, count(*)::int as n, sum(v)::float as v from o where staff = any($1::uuid[]) group by 1, 2, 3`,
    [staff, from, to],
  );
  const out = new Map<string, Achieved>();
  for (const r of rows) {
    const a = out.get(r.staff) ?? { ...ZERO };
    if (r.retail) { a.retailValue += r.v; a.retailOrders += r.n; }
    else { a.value += r.v; a.orders += r.n; if (r.officer) a.byOfficer += r.v; else a.byParty += r.v; }
    out.set(r.staff, a);
  }
  for (const a of out.values()) for (const k of Object.keys(a) as Array<keyof Achieved>) a[k] = Math.round(a[k] * 100) / 100;
  return out;
}

const nextMonth = (m: string) => { const [y, mo] = m.split("-").map(Number); return mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, "0")}-01`; };
const prevMonth = (m: string) => { const [y, mo] = m.split("-").map(Number); return mo === 1 ? `${y - 1}-12-01` : `${y}-${String(mo - 1).padStart(2, "0")}-01`; };

export async function achievement(staffUid: string, month: string): Promise<Achieved> {
  const m = monthStart(month);
  return (await achievedFor([staffUid], m, nextMonth(m))).get(staffUid) ?? { ...ZERO };
}

export interface SalesPerson {
  uid: string;
  name: string;
  code: string | null;
  designation: string | null;
  phone: string | null;
  managerUid: string | null;
  /** 0 = top of the tree */
  depth: number;
  /** in the sales team themselves (a manager above the team may not be) */
  sales: boolean;
  target: number | null;
  achieved: Achieved;
  /** everyone under them, them included: target and achieved added up (only when someone reports to them) */
  team: { people: number; target: number; value: number; retailValue: number } | null;
  today: { dayStarted: string | null; visits: number; verified: number; ordered: number };
}

/**
 * The sales team for a month, in tree order (each manager followed by their reports). Managers above the team who are
 * not in sales themselves are included so the tree has its top.
 */
export async function salesTree(month: string): Promise<SalesPerson[]> {
  const m = monthStart(month);
  const rows = await query<{ uid: string; name: string; code: string | null; designation: string | null; phone: string | null; manager: string | null; sales: boolean; target: number | null; day_started: string | null; visits: number; verified: number; ordered: number }>(
    `with recursive base as (select s.uid from fp_staff s where s.active = 1 and ${IS_SALES("s")}),
     up as (
       select uid from base
       union
       select s.reporting_manager_uid from fp_staff s join up on up.uid = s.uid
        where s.reporting_manager_uid is not null and s.reporting_manager_uid <> s.uid
     )
     select s.uid, ${NAME("s")} as name, s.employee_code as code, dg.designation, s.phone,
            case when s.reporting_manager_uid in (select uid from up) and s.reporting_manager_uid <> s.uid then s.reporting_manager_uid end as manager,
            s.uid in (select uid from base) as sales, t.value::float as target,
            sd.started_at as day_started,
            (select count(*)::int from sf_visit v where v.staff_uid = s.uid and v.work_date = (now() at time zone 'Asia/Kolkata')::date) as visits,
            (select count(*)::int from sf_visit v where v.staff_uid = s.uid and v.work_date = (now() at time zone 'Asia/Kolkata')::date and v.verified) as verified,
            (select count(distinct b.from_firm_uid)::int from fp_booking_order b join fp_firm f on f.uid = b.from_firm_uid
              where (case when b.app_kind = 'salesman' and b.staff_uid is not null then b.staff_uid else f.sales_contact_uid end) = s.uid and not ${RETAIL_FIRM("f")} and ${LIVE}
                and (b.booking_time at time zone 'Asia/Kolkata')::date = (now() at time zone 'Asia/Kolkata')::date) as ordered
       from fp_staff s
       left join fp_designation dg on dg.uid = s.designation_uid
       left join sf_target t on t.staff_uid = s.uid and t.month = $1
       left join sf_day sd on sd.staff_uid = s.uid and sd.work_date = (now() at time zone 'Asia/Kolkata')::date
      where s.uid in (select uid from up) and s.active = 1
      order by name`,
    [m],
  );
  const ach = await achievedFor(rows.map((r) => r.uid), m, nextMonth(m));
  const kids = new Map<string | null, typeof rows>();
  for (const r of rows) kids.set(r.manager, [...(kids.get(r.manager) ?? []), r]);
  const out: SalesPerson[] = [];
  const seen = new Set<string>();
  const walk = (r: (typeof rows)[number], depth: number) => {
    if (seen.has(r.uid)) return;
    seen.add(r.uid);
    const me: SalesPerson = {
      uid: r.uid, name: r.name, code: r.code, designation: r.designation, phone: r.phone, managerUid: r.manager, depth, sales: r.sales,
      target: r.target, achieved: ach.get(r.uid) ?? { ...ZERO }, team: null,
      today: { dayStarted: r.day_started ? new Date(r.day_started).toISOString() : null, visits: r.visits, verified: r.verified, ordered: r.ordered },
    };
    out.push(me);
    const start = out.length;
    for (const k of kids.get(r.uid) ?? []) walk(k, depth + 1);
    const below = out.slice(start);
    if (below.length) {
      const all = [me, ...below];
      me.team = {
        people: all.length,
        target: all.reduce((a, p) => a + (p.target ?? 0), 0),
        value: Math.round(all.reduce((a, p) => a + p.achieved.value, 0) * 100) / 100,
        retailValue: Math.round(all.reduce((a, p) => a + p.achieved.retailValue, 0) * 100) / 100,
      };
    }
  };
  for (const r of kids.get(null) ?? []) walk(r, 0);
  for (const r of rows) walk(r, 0); // anyone in a reporting loop
  return out;
}

/** Sets (or, with null, clears) one person's target for a month and logs the change. */
export async function setTarget(staffUid: string, month: string, value: number | null, actor: string): Promise<void> {
  const m = monthStart(month);
  if (value !== null && (!Number.isFinite(value) || value < 0 || value > 1e11)) throw new Error("Enter a target in rupees.");
  await tx(async (c) => {
    const old = (await c.query<{ value: string }>(`select value from sf_target where staff_uid = $1 and month = $2 for update`, [staffUid, m])).rows[0];
    const before = old ? Number(old.value) : null;
    if (before === value) return;
    if (value === null) await c.query(`delete from sf_target where staff_uid = $1 and month = $2`, [staffUid, m]);
    else await c.query(
      `insert into sf_target (staff_uid, month, value, set_by) values ($1, $2, $3, $4)
       on conflict (staff_uid, month) do update set value = excluded.value, set_by = excluded.set_by, set_at = now()`,
      [staffUid, m, value, actor],
    );
    await c.query(`insert into sf_target_log (staff_uid, month, old_value, new_value, actor) values ($1, $2, $3, $4, $5)`, [staffUid, m, before, value, actor]);
  });
}

/** Copies last month's targets into this month for everyone who has none yet; returns how many were copied. */
export async function copyTargets(month: string, actor: string): Promise<number> {
  const m = monthStart(month);
  const prev = prevMonth(m);
  return tx(async (c) => {
    const rows = (await c.query<{ staff_uid: string; value: string }>(
      `insert into sf_target (staff_uid, month, value, set_by)
       select p.staff_uid, $1, p.value, $3 from sf_target p
        where p.month = $2 and not exists (select 1 from sf_target t where t.staff_uid = p.staff_uid and t.month = $1)
       returning staff_uid, value`,
      [m, prev, actor],
    )).rows;
    for (const r of rows) await c.query(`insert into sf_target_log (staff_uid, month, old_value, new_value, actor) values ($1, $2, null, $3, $4)`, [r.staff_uid, m, r.value, actor]);
    return rows.length;
  });
}

/** The target history of one person, newest first. */
export const targetLog = (staffUid: string) =>
  query<{ month: string; old: number | null; new: number | null; actor: string; at: Date }>(
    `select to_char(month, 'YYYY-MM') as month, old_value::float as old, new_value::float as new, actor, at from sf_target_log where staff_uid = $1 order by at desc limit 50`,
    [staffUid],
  );

/** One person's target and achieved for each of the last `n` months, oldest first. */
export async function targetMonths(staffUid: string, n = 6): Promise<Array<{ month: string; target: number | null; achieved: Achieved }>> {
  const months: string[] = [];
  let m = monthStart(null);
  for (let i = 0; i < n; i++) { months.unshift(m); m = prevMonth(m); }
  const targets = await query<{ month: string; value: number }>(`select to_char(month, 'YYYY-MM-DD') as month, value::float as value from sf_target where staff_uid = $1 and month = any($2::date[])`, [staffUid, months]);
  const t = new Map(targets.map((r) => [r.month, r.value]));
  return Promise.all(months.map(async (mm) => ({ month: mm, target: t.get(mm) ?? null, achieved: (await achievedFor([staffUid], mm, nextMonth(mm))).get(staffUid) ?? { ...ZERO } })));
}

/** Is this person in the sales team? */
export async function isSales(staffUid: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(staffUid)) return false;
  return !!(await one(`select 1 from fp_staff s where s.uid = $1 and ${IS_SALES("s")}`, [staffUid]));
}
