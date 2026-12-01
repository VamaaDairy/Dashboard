import "server-only";
import { one, query } from "@/lib/db";
import { trail, type TrailPoint } from "@/lib/employee/admin";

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
  /** the distributor above a retailer */
  parent: string | null;
  area: string | null;
  lat: number | null;
  lng: number | null;
  visit: { inAt: string; outAt: string | null; verified: boolean; distanceM: number | null; outcome: string | null } | null;
  orders: Array<{ uid: string; orderId: number | null; value: number; placedBy: "officer" | "party" | "office"; by: string | null; at: string }>;
  state: PartyState;
}

export interface SalesDay {
  date: string;
  punchIn: { at: string; lat: number | null; lng: number | null } | null;
  punchOut: { at: string; lat: number | null; lng: number | null } | null;
  points: TrailPoint[];
  km: number;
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
    query<{ uid: string; name: string; code: string | null; retail: boolean; parent: string | null; area: string | null; lat: number | null; lng: number | null }>(
      `select f.uid, f.name, f.firm_code as code, coalesce(upper(ch.channel_code) = 'RT', false) as retail, p.name as parent,
              coalesce(nullif(f.place, ''), f.city) as area, nullif(f.latitude, 0)::float as lat, nullif(f.longitude, 0)::float as lng
         from fp_firm f left join fp_channel ch on ch.uid = f.channel_uid left join fp_firm p on p.uid = f.parent_firm_uid
        where f.sales_contact_uid = $1 and f.active = 1 and ($2 or coalesce(upper(ch.channel_code), '') <> 'RT')
        order by f.name`,
      [staffUid, withRetailers],
    ),
    query<{ firm: string; name: string; in_at: string; out_at: string | null; verified: boolean; distance_m: number | null; outcome: string | null; mine: boolean }>(
      `select v.firm_uid as firm, f.name, v.check_in_at as in_at, v.check_out_at as out_at, v.verified, v.distance_m, v.outcome,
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
      visit: v ? { inAt: iso(v.in_at)!, outAt: iso(v.out_at), verified: v.verified, distanceM: v.distance_m, outcome: v.outcome } : null,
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
