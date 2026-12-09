import "server-only";
import { one, query } from "@/lib/db";
import { trail, type TrailPoint, type TrailVisit } from "@/lib/employee/admin";
import { walkedOn } from "@/lib/salesforce";
import { IS_SALES } from "@/lib/salesforce/targets";
import type { VisitResponse } from "@/lib/salesforce/outcomes";

/** The kinds of customer an officer looks after, by channel. Only DB and SS are distributors. */
export type PartyKind = "distributor" | "retailer" | "parlour" | "institution" | "mfs" | "other";
const KIND_SQL = `case upper(coalesce(ch.channel_code, '')) when 'DB' then 'distributor' when 'SS' then 'distributor' when 'RT' then 'retailer'
  when 'PT' then 'parlour' when 'IT' then 'institution' when 'MFS' then 'mfs' else 'other' end`;

// ---------------------------------------------------------------- the planned route

export interface PlannedStop { uid: string; name: string; beat: string; lat: number; lng: number; visited: boolean }

/**
 * The route the officer should walk on `date`: the stores of every beat of theirs set for that weekday, in a sensible
 * walking order (nearest next, from where they punched in, else from the first store). Stores without a saved location
 * cannot be placed and are counted apart.
 */
export async function plannedRoute(staffUid: string, date: string): Promise<{ beats: string[]; stops: PlannedStop[]; unplaced: number }> {
  const wd = (await one<{ d: number }>(`select extract(dow from $1::date)::int as d`, [date]))!.d;
  const beats = (await query<{ uid: string; name: string; day: string | null }>(
    `select b.uid, b.beat_name as name, nullif(trim(b.day_of_visit), '') as day from fp_beat b
      where coalesce(b.status, 1) <> 0
        and (b.staff_uid = $1 or exists (select 1 from fp_staff_beat sb where sb.beat_uid = b.uid and sb.staff_uid = $1 and sb.unassigned_date is null and coalesce(sb.status, 1) <> 0))`,
    [staffUid],
  )).filter((b) => walkedOn(b.day, wd));
  if (!beats.length) return { beats: [], stops: [], unplaced: 0 };
  const [stores, start, visited] = await Promise.all([
    query<{ uid: string; name: string; beat: string; lat: number | null; lng: number | null }>(
      `select f.uid, f.name, b.beat_name as beat, nullif(f.latitude, 0)::float as lat, nullif(f.longitude, 0)::float as lng
         from fp_firm f join fp_beat b on b.uid = f.beat_uid where f.beat_uid = any($1::uuid[]) and f.active = 1`,
      [beats.map((b) => b.uid)],
    ),
    one<{ lat: number | null; lng: number | null }>(`select start_lat as lat, start_lng as lng from sf_day where staff_uid = $1 and work_date = $2`, [staffUid, date]),
    query<{ firm: string }>(`select distinct firm_uid::text as firm from sf_visit where staff_uid = $1 and work_date = $2`, [staffUid, date]),
  ]);
  const seen = new Set(visited.map((v) => v.firm));
  const placed = stores.filter((s) => s.lat !== null && s.lng !== null) as Array<{ uid: string; name: string; beat: string; lat: number; lng: number }>;
  // nearest next, from the punch-in point
  const left = [...placed];
  const out: PlannedStop[] = [];
  let at = start?.lat != null && start.lng != null ? { lat: start.lat, lng: start.lng } : left[0] ? { lat: left[0].lat, lng: left[0].lng } : null;
  while (left.length && at) {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < left.length; i++) {
      const d = (left[i].lat - at.lat) ** 2 + ((left[i].lng - at.lng) * Math.cos((at.lat * Math.PI) / 180)) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    const s = left.splice(best, 1)[0];
    out.push({ ...s, visited: seen.has(s.uid) });
    at = s;
  }
  return { beats: beats.map((b) => b.name), stops: out, unplaced: stores.length - placed.length };
}

// ---------------------------------------------------------------- everyone's day

export interface TeamDayRow {
  uid: string;
  name: string;
  designation: string | null;
  manager: string | null;
  dayStarted: string | null;
  dayEnded: string | null;
  start: { lat: number; lng: number } | null;
  last: { lat: number; lng: number; at: string } | null;
  pings: number;
  visits: number;
  verified: number;
  /** distinct assigned distributors visited */
  distributorsVisited: number;
  distributors: number;
  orders: number;
  value: number;
}

/** Every sales-team member's day on `date`: punch in/out, visits (on location), distributors covered, orders booked. */
export async function teamDay(date: string): Promise<TeamDayRow[]> {
  const rows = await query<TeamDayRow & { slat: number | null; slng: number | null; llat: number | null; llng: number | null; lat_at: string | null }>(
    `select s.uid, trim(concat_ws(' ', s.first_name, s.last_name)) as name, dg.designation, trim(concat_ws(' ', m.first_name, m.last_name)) as manager,
            sd.started_at as "dayStarted", sd.ended_at as "dayEnded", sd.start_lat as slat, sd.start_lng as slng,
            loc.lat as llat, loc.lng as llng, loc.recorded_at as lat_at,
            (select count(*)::int from sf_location l where l.staff_uid = s.uid and (l.recorded_at at time zone 'Asia/Kolkata')::date = $1) as pings,
            (select count(*)::int from sf_visit v where v.staff_uid = s.uid and v.work_date = $1) as visits,
            (select count(*)::int from sf_visit v where v.staff_uid = s.uid and v.work_date = $1 and v.verified) as verified,
            (select count(distinct v.firm_uid)::int from sf_visit v join fp_firm f on f.uid = v.firm_uid left join fp_channel ch on ch.uid = f.channel_uid
              where v.staff_uid = s.uid and v.work_date = $1 and f.sales_contact_uid = s.uid and upper(ch.channel_code) in ('DB', 'SS')) as "distributorsVisited",
            (select count(*)::int from fp_firm f left join fp_channel ch on ch.uid = f.channel_uid
              where f.sales_contact_uid = s.uid and f.active = 1 and upper(ch.channel_code) in ('DB', 'SS')) as distributors,
            (select count(*)::int from fp_booking_order b where b.app_kind = 'salesman' and b.staff_uid = s.uid
               and (b.booking_time at time zone 'Asia/Kolkata')::date = $1 and lower(coalesce(b.status, '')) not in ('cancelled', 'rejected')) as orders,
            (select coalesce(sum(b.total_cost), 0)::float from fp_booking_order b where b.app_kind = 'salesman' and b.staff_uid = s.uid
               and (b.booking_time at time zone 'Asia/Kolkata')::date = $1 and lower(coalesce(b.status, '')) not in ('cancelled', 'rejected')) as value
       from fp_staff s
       left join fp_designation dg on dg.uid = s.designation_uid
       left join fp_staff m on m.uid = s.reporting_manager_uid
       left join sf_day sd on sd.staff_uid = s.uid and sd.work_date = $1
       left join lateral (select lat, lng, recorded_at from sf_location l where l.staff_uid = s.uid and (l.recorded_at at time zone 'Asia/Kolkata')::date = $1
                           order by recorded_at desc limit 1) loc on true
      where s.active = 1 and ${IS_SALES("s")}
      order by (sd.started_at is null), name`,
    [date],
  );
  const iso = (v: string | null) => (v ? new Date(v).toISOString() : null);
  return rows.map(({ slat, slng, llat, llng, lat_at, ...r }) => ({
    ...r,
    dayStarted: iso(r.dayStarted), dayEnded: iso(r.dayEnded),
    start: slat != null && slng != null ? { lat: slat, lng: slng } : null,
    last: llat != null && llng != null ? { lat: llat, lng: llng, at: iso(lat_at)! } : null,
  }));
}

/** What the team map draws for one person: the route their phone recorded ([lng, lat], thinned) and their outlet visits. */
export interface TeamTrack {
  path: Array<[number, number]>;
  km: number;
  visits: Array<{ firm: string; name: string; lat: number; lng: number; at: string; verified: boolean; outcome: string | null }>;
}

/** Everyone's route and visits on `date`, by staff uid, for the team map. */
export async function teamTracks(date: string): Promise<Record<string, TeamTrack>> {
  const [pts, vis] = await Promise.all([
    query<{ uid: string; lat: number; lng: number }>(
      `select staff_uid as uid, lat, lng from sf_location
        where (recorded_at at time zone 'Asia/Kolkata')::date = $1 and (accuracy is null or accuracy <= 100) order by staff_uid, recorded_at`,
      [date],
    ),
    query<{ uid: string; firm: string; name: string; lat: number; lng: number; at: string; verified: boolean; outcome: string | null }>(
      `select v.staff_uid as uid, v.firm_uid as firm, f.name, coalesce(nullif(f.latitude, 0), v.in_lat)::float as lat, coalesce(nullif(f.longitude, 0), v.in_lng)::float as lng,
              v.check_in_at as at, v.verified, v.outcome
         from sf_visit v join fp_firm f on f.uid = v.firm_uid where v.work_date = $1 order by v.check_in_at`,
      [date],
    ),
  ]);
  const out: Record<string, TeamTrack> = {};
  const of = (uid: string) => (out[uid] ??= { path: [], km: 0, visits: [] });
  const all = new Map<string, TrailPoint[]>();
  for (const p of pts) all.set(p.uid, [...(all.get(p.uid) ?? []), { lat: p.lat, lng: p.lng, at: "", speed: null, battery: null }]);
  for (const [uid, list] of all) {
    // at most ~800 points a person on the team map; the km from all of them
    const step = Math.max(1, Math.ceil(list.length / 800));
    const t = of(uid);
    t.km = km(list);
    t.path = list.filter((_, i) => i % step === 0 || i === list.length - 1).map((p) => [p.lng, p.lat]);
  }
  for (const v of vis) of(v.uid).visits.push({ firm: v.firm, name: v.name, lat: v.lat, lng: v.lng, at: new Date(v.at).toISOString(), verified: v.verified, outcome: v.outcome });
  return out;
}

/** A customer assigned to a sales officer, for their map: [firm uid, name, kind, lat, lng]. */
export type AssignedOutlet = [string, string, PartyKind, number, number];

/** Every sales officer's assigned customers with a map pin (distributors, retailers, parlours...), by staff uid. */
export async function teamOutlets(): Promise<Record<string, AssignedOutlet[]>> {
  const rows = await query<{ staff: string; uid: string; name: string; kind: PartyKind; lat: number; lng: number }>(
    `select f.sales_contact_uid as staff, f.uid, f.name, ${KIND_SQL} as kind, f.latitude::float as lat, f.longitude::float as lng
       from fp_firm f left join fp_channel ch on ch.uid = f.channel_uid
      where f.active = 1 and f.sales_contact_uid is not null and nullif(f.latitude, 0) is not null and nullif(f.longitude, 0) is not null
      order by f.name`,
  );
  const out: Record<string, AssignedOutlet[]> = {};
  for (const r of rows) (out[r.staff] ??= []).push([r.uid, r.name, r.kind, r.lat, r.lng]);
  return out;
}

/**
 * One sales officer's day for their profile and the app's parties map: where they punched in and out, the route their
 * phone recorded, and each customer assigned to them (fp_firm.sales_contact_uid) with that day's visit and orders -
 * who placed each order (the officer in the Salesforce app, the party in its own app, or the office). Distributors
 * by default; retailers are their sub-parties and come along only when asked for.
 */

const IST_TODAY = `(now() at time zone 'Asia/Kolkata')::date`;
const LIVE = `lower(coalesce(b.status, '')) not in ('cancelled', 'rejected')`;

/** green: visited and ordered · navy: visited, no order · amber: ordered without a visit · grey: not visited */
export type PartyState = "ordered" | "visited" | "ordered_no_visit" | "not_visited";

export interface DayParty {
  uid: string;
  name: string;
  code: string | null;
  retail: boolean;
  /** what kind of customer: distributor (DB / SS), retailer, parlour (PT), institution, MFS store, or other */
  kind: PartyKind;
  /** the distributor above a retailer */
  parent: string | null;
  area: string | null;
  lat: number | null;
  lng: number | null;
  visit: ({ inAt: string; outAt: string | null; verified: boolean; distanceM: number | null } & VisitResponse) | null;
  orders: Array<{ uid: string; orderId: number | null; value: number; placedBy: "officer" | "party" | "office"; by: string | null; at: string }>;
  state: PartyState;
}

export interface SalesDay {
  date: string;
  punchIn: { at: string; lat: number | null; lng: number | null } | null;
  punchOut: { at: string; lat: number | null; lng: number | null } | null;
  points: TrailPoint[];
  km: number;
  /** every outlet visit of the day, in the order they were made (at the store's saved spot), with what was ordered on it */
  visits: TrailVisit[];
  parties: DayParty[];
  /** visits to customers not assigned to them (another officer's, or no officer) */
  otherVisits: Array<{ name: string; inAt: string; verified: boolean }>;
}

export function partyState(visited: boolean, ordered: boolean): PartyState {
  return visited ? (ordered ? "ordered" : "visited") : ordered ? "ordered_no_visit" : "not_visited";
}

const km = (p: TrailPoint[]) => {
  let m = 0;
  for (let i = 1; i < p.length; i++) {
    const r = (d: number) => (d * Math.PI) / 180;
    const h = Math.sin(r(p[i].lat - p[i - 1].lat) / 2) ** 2 + Math.cos(r(p[i - 1].lat)) * Math.cos(r(p[i].lat)) * Math.sin(r(p[i].lng - p[i - 1].lng) / 2) ** 2;
    m += 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  return Math.round(m / 100) / 10;
};

export async function salesDay(staffUid: string, date: string | null, withRetailers = false): Promise<SalesDay> {
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : (await one<{ d: string }>(`select ${IST_TODAY}::text as d`))!.d;
  const [t, sd, parties, visits, orders] = await Promise.all([
    trail(staffUid, day),
    one<{ started_at: string; start_lat: number | null; start_lng: number | null; ended_at: string | null; end_lat: number | null; end_lng: number | null }>(
      `select started_at, start_lat, start_lng, ended_at, end_lat, end_lng from sf_day where staff_uid = $1 and work_date = $2`, [staffUid, day]),
    query<{ uid: string; name: string; code: string | null; retail: boolean; kind: PartyKind; parent: string | null; area: string | null; lat: number | null; lng: number | null }>(
      `select f.uid, f.name, f.firm_code as code, coalesce(upper(ch.channel_code) = 'RT', false) as retail, ${KIND_SQL} as kind, p.name as parent,
              coalesce(nullif(f.place, ''), f.city) as area, nullif(f.latitude, 0)::float as lat, nullif(f.longitude, 0)::float as lng
         from fp_firm f left join fp_channel ch on ch.uid = f.channel_uid left join fp_firm p on p.uid = f.parent_firm_uid
        where f.sales_contact_uid = $1 and f.active = 1 and ($2 or coalesce(upper(ch.channel_code), '') <> 'RT')
        order by f.name`,
      [staffUid, withRetailers],
    ),
    query<{ firm: string; name: string; in_at: string; out_at: string | null; verified: boolean; distance_m: number | null; mine: boolean } & VisitResponse>(
      `select v.firm_uid as firm, f.name, v.check_in_at as in_at, v.check_out_at as out_at, v.verified, v.distance_m, v.outcome,
              v.notes, v.next_order_on::text as "nextOrderOn", v.next_order_value::float as "nextOrderValue", v.complaint,
              coalesce(f.sales_contact_uid = $1, false) as mine
         from sf_visit v join fp_firm f on f.uid = v.firm_uid where v.staff_uid = $1 and v.work_date = $2 order by v.check_in_at`,
      [staffUid, day],
    ),
    query<{ firm: string; uid: string; order_id: number | null; value: number; app_kind: string | null; by: string | null; at: string }>(
      `select b.from_firm_uid as firm, b.uid, b.order_id, coalesce(b.total_cost, 0)::float as value, b.app_kind,
              case when b.app_kind = 'salesman' then trim(concat_ws(' ', st.first_name, st.last_name)) end as by, b.booking_time as at
         from fp_booking_order b join fp_firm f on f.uid = b.from_firm_uid left join fp_staff st on st.uid = b.staff_uid
        where (f.sales_contact_uid = $1 or (b.app_kind = 'salesman' and b.staff_uid = $1)) and ${LIVE}
          and (b.booking_time at time zone 'Asia/Kolkata')::date = $2
        order by b.booking_time`,
      [staffUid, day],
    ),
  ]);
  const visitOf = new Map<string, (typeof visits)[number]>();
  for (const v of visits) if (!visitOf.has(v.firm)) visitOf.set(v.firm, v);
  const ordersOf = new Map<string, DayParty["orders"]>();
  for (const o of orders) {
    const placedBy = o.app_kind === "salesman" ? "officer" : o.app_kind === "distributor" || o.app_kind === "retailer" ? "party" : "office";
    ordersOf.set(o.firm, [...(ordersOf.get(o.firm) ?? []), { uid: o.uid, orderId: o.order_id, value: o.value, placedBy, by: o.by, at: new Date(o.at).toISOString() }]);
  }
  const iso = (v: string | null) => (v ? new Date(v).toISOString() : null);
  const out: DayParty[] = parties.map((p) => {
    const v = visitOf.get(p.uid);
    const os = ordersOf.get(p.uid) ?? [];
    return {
      ...p,
      visit: v ? {
        inAt: iso(v.in_at)!, outAt: iso(v.out_at), verified: v.verified, distanceM: v.distance_m,
        outcome: v.outcome, notes: v.notes, nextOrderOn: v.nextOrderOn, nextOrderValue: v.nextOrderValue, complaint: v.complaint,
      } : null,
      orders: os,
      state: partyState(!!v, os.length > 0),
    };
  });
  // visited / ordered first, then the rest by name
  const rank: Record<PartyState, number> = { ordered: 0, visited: 1, ordered_no_visit: 2, not_visited: 3 };
  out.sort((a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name));
  return {
    date: day,
    punchIn: sd ? { at: iso(sd.started_at)!, lat: sd.start_lat, lng: sd.start_lng } : null,
    punchOut: sd?.ended_at ? { at: iso(sd.ended_at)!, lat: sd.end_lat, lng: sd.end_lng } : null,
    points: t.points,
    km: km(t.points),
    visits: t.visits,
    parties: out,
    otherVisits: visits.filter((v) => !v.mine).map((v) => ({ name: v.name, inAt: iso(v.in_at)!, verified: v.verified })),
  };
}

export interface SalesMonth { workingDays: number; visits: number; verified: number; orders: number }

/** This month so far: days they started, visits (on location), orders they booked. */
export async function salesMonth(staffUid: string): Promise<SalesMonth> {
  const r = await one<SalesMonth>(
    `select (select count(*)::int from sf_day where staff_uid = $1 and work_date >= date_trunc('month', ${IST_TODAY})) as "workingDays",
            (select count(*)::int from sf_visit where staff_uid = $1 and work_date >= date_trunc('month', ${IST_TODAY})) as visits,
            (select count(*)::int from sf_visit where staff_uid = $1 and verified and work_date >= date_trunc('month', ${IST_TODAY})) as verified,
            (select count(*)::int from fp_booking_order b where b.app_kind = 'salesman' and b.staff_uid = $1 and ${LIVE}
               and b.booking_time >= date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata') as orders`,
    [staffUid],
  );
  return r ?? { workingDays: 0, visits: 0, verified: 0, orders: 0 };
}

/** Their beats (routes), for the header. */
export const beatsOf = (staffUid: string) =>
  query<{ name: string; day: string | null }>(
    `select b.beat_name as name, null::text as day from fp_beat b where b.staff_uid = $1 and coalesce(b.status, 1) <> 0
     union
     select b.beat_name, null from fp_staff_beat sb join fp_beat b on b.uid = sb.beat_uid
      where sb.staff_uid = $1 and sb.unassigned_date is null and coalesce(sb.status, 1) <> 0
     order by 1`,
    [staffUid],
  );
