import "server-only";
import { photoUrlOf } from "@/lib/shop/catalog";
import type { PoolClient } from "pg";
import { one, query, tx } from "@/lib/db";
import { pushToRole } from "@/lib/push";
import { tellOrders } from "@/lib/orders/notify";
import { haversine, shortestPath } from "@/lib/shop/route-plan";
import { pingsBetween, toTrack, type LngLat, type Ping } from "@/lib/shop/track";
import { roadPlan, roadThrough, type RoadPlan } from "./road";
import { olaEnabled, route as olaRoute } from "@/lib/shop/ola";
import type { OrderStep } from "./steps";
export { ROAD, STEP_LABEL, type OrderStep } from "./steps";
export { OFF_ROAD_M, tripDeviation, type TripDeviation } from "./deviation";

/**
 * Dispatch -> delivery for trade orders (db/104): the office puts a day's confirmed orders on trips (usually one per
 * route) and gives each trip to a transporter; the transporter runs it in the Gaia Delivery app.
 *
 *   trip     planned ──start──▶ on_the_way ──end──▶ completed      (planned / on_the_way ──cancel──▶ cancelled)
 *   stop     pending ──▶ delivered | not_delivered
 *
 * Starting a trip dispatches every order on it; each stop's outcome is written to the order's history
 * (dist_order_event) with the time, so the buyer's app shows placed -> confirmed -> dispatched -> delivered.
 */

export type TripStatus = "planned" | "on_the_way" | "completed" | "cancelled";

/**
 * The plant at Tum Gaon (Mahasamund; Plus Code 7MH454JJ+9PP), where every distributor and retailer delivery starts.
 * DISPATCH_PLANT_LAT / DISPATCH_PLANT_LNG on the server move the pin.
 */
export function plant(): { name: string; lat: number; lng: number } {
  const lat = Number(process.env.DISPATCH_PLANT_LAT), lng = Number(process.env.DISPATCH_PLANT_LNG);
  const set = Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0);
  return { name: "Gaia Plant, Tum Gaon", lat: set ? lat : 21.1809625, lng: set ? lng : 82.1318281 };
}

/** Pins in the shortest order to visit from the plant (straight-line distances); points without a pin keep their place at the end. */
export function orderFromPlant<T extends { lat: number | null; lng: number | null }>(points: T[]): T[] {
  const pinned = points.filter((p) => p.lat !== null && p.lng !== null) as Array<T & { lat: number; lng: number }>;
  const rest = points.filter((p) => p.lat === null || p.lng === null);
  if (pinned.length < 2) return [...pinned, ...rest];
  const all = [plant(), ...pinned];
  const d = all.map((a) => all.map((b) => haversine(a, b)));
  return [...shortestPath(d).map((k) => pinned[k - 1]), ...rest];
}
export type StopStatus = "pending" | "delivered" | "not_delivered";
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const r2 = (n: number) => Math.round(n * 100) / 100;
const KEY = (sql: string) => `regexp_replace(lower(${sql}), '[^a-z0-9]', '', 'g')`;

/** The day an order is for: its delivery date, else the day after it was booked (India time). */
const DELIVERY = `coalesce(b.delivery_date, (b.booking_time at time zone 'Asia/Kolkata')::date + 1)`;
/** Trade orders: from the apps (distributors, retailers, sales officers) and primary orders booked in the ERP. */
const TRADE = `(b.app_kind is not null or b.order_type = 'PRIMARY')`;
/** The route of a buyer: its party on the route sheet, else its beat. */
const ROUTE_JOIN = `
  left join lateral (
    select x.route_id from route_order_party x
     where x.active and (x.firm_uid = f.uid or x.name_key = ${KEY("f.name")})
     order by (x.firm_uid is not distinct from f.uid) desc limit 1
  ) pt on true
  left join route_order_route rr on rr.id = pt.route_id
  left join fp_beat bt on bt.uid = f.beat_uid`;
const ROUTE_NAME = `coalesce(rr.name, nullif(trim(bt.beat_name), ''), 'No route')`;

// ------------------------------------------------------------------------------------------------ the board

export interface DispatchOrder {
  uid: string;
  orderId: number;
  buyer: string;
  buyerCode: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  lat: number | null;
  lng: number | null;
  routeId: number | null;
  route: string;
  items: number;
  qty: number;
  total: number;
  /** the trip it is on, if any */
  tripId: number | null;
  /** the day it was ordered and the day it goes out (YYYY-MM-DD) */
  orderDate: string;
  deliveryDate: string;
}

/**
 * The trade orders for [date] that MIS has sent to Logistics (fixed), from active customers, with the trip each is on.
 * Orders already on a trip from before sending existed stay listed.
 */
export async function dispatchOrders(date: string): Promise<DispatchOrder[]> {
  return query<DispatchOrder>(
    `select b.uid, b.order_id as "orderId", f.name as buyer, f.firm_code as "buyerCode", f.phone, f.address, f.city,
            f.latitude::float as lat, f.longitude::float as lng, rr.id as "routeId", ${ROUTE_NAME} as route,
            b.total_item::int as items, b.total_quantity::float as qty, b.total_cost::float as total, s.trip_id as "tripId",
            to_char(b.booking_time at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as "orderDate", to_char(${DELIVERY}, 'YYYY-MM-DD') as "deliveryDate"
       from fp_booking_order b
       join fp_firm f on f.uid = b.from_firm_uid
       ${ROUTE_JOIN}
       left join dist_trip_stop s on s.order_uid = b.uid
      where ${TRADE} and ${DELIVERY} = $1::date and lower(b.status) = 'confirmed' and f.active = 1
        and (s.trip_id is not null or exists (select 1 from route_order_sent rs where rs.order_uid = b.uid))
      order by ${ROUTE_NAME}, f.name, b.order_id`,
    [date],
  );
}

export interface TripStop {
  id: number;
  seq: number;
  orderUid: string;
  orderId: number;
  buyer: string;
  phone: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  items: number;
  qty: number;
  total: number;
  status: StopStatus;
  deliveredAt: string | null;
  receivedBy: string | null;
  note: string | null;
  gapM: number | null;
  /** how a delivered stop was proved: "code", "photo" or "code+photo" */
  proof: string | null;
  /** photos the transporter took for this order */
  photos: number;
  lines: Array<{ name: string; qty: number; image: string | null }>;
}

export interface Trip {
  id: number;
  /** where the truck sets out from (the plant) */
  origin: { name: string; lat: number; lng: number };
  date: string;
  routeId: number | null;
  route: string;
  status: TripStatus;
  transporter: { id: number; name: string; phone: string; lat: number | null; lng: number | null; locationAt: string | null } | null;
  vehicleNo: string | null;
  /** the Transport master's vehicle that goes, and its driver as they were when the trip was planned */
  vehicleId: string | null;
  driverName: string | null;
  driverPhone: string | null;
  notes: string | null;
  createdBy: string | null;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  /** the transporter accepted the load at the plant (the handover); null until then */
  loadedAt: string | null;
  loadedBy: string | null;
  /** Logistics confirmed the trip (the dispatch); until then the transporter does not see it. Null: waiting */
  dispatchedAt: string | null;
  dispatchedBy: string | null;
  stops: TripStop[];
  qty: number;
  total: number;
}

// a product's first photo, as a full link the apps can open
const PHOTO = `(select ${photoUrlOf("pi")} from fp_product_image pi where pi.product_uid = p.uid and pi.archived_at is null order by pi.imagesno nulls last limit 1)`;

const TRIP_SELECT = `
  select t.id, t.trip_date::text as date, t.route_id as "routeId", t.route_name as route, t.status, t.vehicle_no as "vehicleNo",
         t.vehicle_id as "vehicleId", t.driver_name as "driverName", t.driver_phone as "driverPhone",
         t.notes, t.created_by as "createdBy", t.created_at as "createdAt", t.started_at as "startedAt", t.ended_at as "endedAt",
         t.loaded_at as "loadedAt", t.loaded_by as "loadedBy", t.dispatched_at as "dispatchedAt", t.dispatched_by as "dispatchedBy",
         case when r.id is null then null else json_build_object('id', r.id, 'name', r.name, 'phone', r.phone, 'lat', r.lat, 'lng', r.lng, 'locationAt', r.location_at) end as transporter,
         coalesce((
           select json_agg(json_build_object(
             'id', s.id, 'seq', s.seq, 'orderUid', s.order_uid, 'orderId', b.order_id, 'buyer', f.name, 'phone', f.phone, 'address', f.address,
             'lat', f.latitude::float, 'lng', f.longitude::float, 'items', b.total_item::int, 'qty', b.total_quantity::float, 'total', b.total_cost::float,
             'status', s.status, 'deliveredAt', s.delivered_at, 'receivedBy', s.received_by, 'note', s.note, 'gapM', s.gap_m, 'proof', s.proof,
             'photos', (select count(*)::int from app_photo p where p.kind = 'delivery_trade' and p.ref = s.order_uid::text),
             'lines', coalesce((select json_agg(json_build_object('name', p.sku_name, 'qty', i.quantity::float, 'image', ${PHOTO}) order by i.order_item_number)
                                  from fp_booking_order_item i join fp_product p on p.uid = i.product_uid where i.booking_order_uid = b.uid), '[]'::json)
           ) order by s.seq)
           from dist_trip_stop s join fp_booking_order b on b.uid = s.order_uid join fp_firm f on f.uid = b.from_firm_uid
          where s.trip_id = t.id), '[]'::json) as stops
    from dist_trip t
    left join shop_rider r on r.id = t.transporter_id`;

const finish = (t: Omit<Trip, "qty" | "total" | "origin">): Trip => ({
  ...t,
  origin: plant(),
  createdAt: new Date(t.createdAt).toISOString(),
  startedAt: t.startedAt ? new Date(t.startedAt).toISOString() : null,
  endedAt: t.endedAt ? new Date(t.endedAt).toISOString() : null,
  qty: t.stops.reduce((s, x) => s + x.qty, 0),
  total: r2(t.stops.reduce((s, x) => s + x.total, 0)),
});

export async function tripsOn(date: string): Promise<Trip[]> {
  return (await query<Omit<Trip, "qty" | "total" | "origin">>(`${TRIP_SELECT} where t.trip_date = $1 and t.status <> 'cancelled' order by t.route_name, t.id`, [date])).map(finish);
}

/** The day's trips (not cancelled), and any trip still on the road from another day: what the Live view follows. */
export async function liveTrips(date: string): Promise<Trip[]> {
  return (await query<Omit<Trip, "qty" | "total" | "origin">>(
    `${TRIP_SELECT} where (t.trip_date = $1 and t.status <> 'cancelled') or t.status = 'on_the_way'
      order by (t.status = 'on_the_way') desc, (t.status = 'planned') desc, t.route_name, t.id`,
    [date],
  )).map(finish);
}

export async function getTrip(id: number): Promise<Trip | null> {
  const t = await one<Omit<Trip, "qty" | "total" | "origin">>(`${TRIP_SELECT} where t.id = $1`, [id]);
  return t ? finish(t) : null;
}

/** The truck's track while the trip ran (or so far). */
/** The truck's road on a trip: its phone's positions from the start to the end (or now), as lines and as they came. */
export async function tripTrack(t: Trip): Promise<{ segments: LngLat[][]; metres: number; pings: Ping[] }> {
  if (!t.transporter || !t.startedAt) return { segments: [], metres: 0, pings: [] };
  const pings = await pingsBetween(t.transporter.id, t.startedAt, t.endedAt ?? new Date());
  const tr = toTrack(pings);
  return { segments: tr.segments, metres: tr.metres, pings };
}

/** The Delivery app logins, each with the Transport master's transporter it belongs to (masterId). */
export const transporters = () =>
  query<{ id: number; name: string; phone: string; vehicleNo: string | null; active: boolean; masterId: string | null }>(
    `select id, name, phone, vehicle_no as "vehicleNo", active, transporter_id as "masterId"
       from shop_rider where kind = 'transporter' order by active desc, name`,
  );

export interface MasterVehicle { id: string; masterId: string; transporter: string; vehicleNo: string; type: string | null; driverName: string | null; driverPhone: string | null }

/** The Transport master's active delivery vehicles and their drivers, to send a trip with. */
export const masterVehicles = () =>
  query<MasterVehicle>(
    `select v.id, v.transporter_id as "masterId", t.name as transporter, v.vehicle_no as "vehicleNo", v.vehicle_type as type,
            v.driver_name as "driverName", v.driver_phone as "driverPhone"
       from transporter_vehicle v join transporter t on t.id = v.transporter_id
      where v.active and t.is_active and t.section = 'delivery'
        and t.scenario_id = (select id from scenario order by (status = 'active') desc, created_at desc limit 1)
      order by t.name, v.vehicle_no`,
  );

export interface RiderMaster {
  /** the Transport master transporter the login drives for */
  transporter: string | null;
  vehicles: Array<{ vehicleNo: string; type: string | null; driverName: string | null; driverPhone: string | null }>;
  /** the routes whose trips go to this login (Transport > Delivery outside plant) */
  routes: string[];
}

/** What the Transport master holds for a Delivery app login: its transporter, their active vehicles and drivers, its routes. */
export async function riderMaster(riderId: number): Promise<RiderMaster> {
  const t = await one<{ name: string; id: string }>(
    `select t.name, t.id from shop_rider s join transporter t on t.id = s.transporter_id where s.id = $1`, [riderId]);
  const [vehicles, routes] = await Promise.all([
    t ? query<RiderMaster["vehicles"][number]>(
      `select vehicle_no as "vehicleNo", vehicle_type as type, driver_name as "driverName", driver_phone as "driverPhone"
         from transporter_vehicle where transporter_id = $1 and active order by vehicle_no`, [t.id]) : Promise.resolve([]),
    query<{ name: string }>(`select name from route_order_route where rider_id = $1 and active order by sort, id`, [riderId]),
  ]);
  return { transporter: t?.name ?? null, vehicles, routes: routes.map((r) => r.name) };
}

/** Each route's transporter (Transport master) and Delivery app login, as set on Transport > Delivery outside plant. */
export const routeAssignments = () =>
  query<{ id: number; masterId: string | null; riderId: number | null }>(
    `select id, transporter_id as "masterId", rider_id as "riderId" from route_order_route`,
  );

// ------------------------------------------------------------------------------------------------ office actions

/** The truck's steps also go to the party's own sales officer (Gaia Salesforce app), not only to one who booked the order. */
const TRUCK_STEP = { partyOfficer: true };

async function event(c: PoolClient, uid: string, action: string, actor: string, kind: "office" | "transporter", note: string | null = null) {
  await c.query(`insert into dist_order_event (order_uid, action, actor, actor_kind, note) values ($1, $2, $3, $4, $5)`, [uid, action, actor, kind, note]);
}


/** Checks the orders can go on a trip: confirmed trade orders MIS has sent to Logistics, not on another trip. */
async function checkOrders(c: PoolClient, uids: string[], tripId: number | null): Promise<string | null> {
  if (!uids.length) return "Pick at least one order.";
  if (uids.length > 200) return "At most 200 orders on one trip.";
  const rows = (await c.query<{ uid: string; status: string; trip: number | null; orderId: number; sent: boolean }>(
    `select b.uid, b.status, s.trip_id as trip, b.order_id as "orderId",
            exists (select 1 from route_order_sent rs where rs.order_uid = b.uid) as sent
       from fp_booking_order b left join dist_trip_stop s on s.order_uid = b.uid
      where b.uid = any($1::uuid[]) and ${TRADE}`,
    [uids],
  )).rows;
  if (rows.length !== new Set(uids).size) return "Some of these orders no longer exist.";
  const bad = rows.find((r) => r.status.toLowerCase() !== "confirmed");
  if (bad) return `Order ${bad.orderId} is ${bad.status.toLowerCase()}, not confirmed.`;
  // a stop already on this trip (from before sending existed) may stay
  const unsent = rows.find((r) => !r.sent && !(tripId !== null && r.trip === tripId));
  if (unsent) return `Order ${unsent.orderId} has not been sent to Logistics by MIS yet.`;
  const taken = rows.find((r) => r.trip !== null && r.trip !== tripId);
  if (taken) return `Order ${taken.orderId} is already on trip ${taken.trip}.`;
  return null;
}

type TripVehicle = { vehicleNo: string | null; vehicleId: string | null; driverName: string | null; driverPhone: string | null };

/**
 * Checks the login and works out the trip's vehicle from the Transport master: the vehicle picked (it must be one of the
 * login's transporter's), or a typed number that is one of theirs, or - nothing given - their only active vehicle;
 * failing that the number typed or the one on the login.
 */
async function tripVehicle(
  c: PoolClient, riderId: number | null, routeId: number | null, vehicleId: string | null | undefined, typed: string | null,
): Promise<TripVehicle | string> {
  let login: { vehicle_no: string | null; transporter_id: string | null } | undefined;
  if (riderId !== null) {
    login = (await c.query<{ vehicle_no: string | null; transporter_id: string | null }>(
      `select vehicle_no, transporter_id from shop_rider where id = $1 and kind = 'transporter' and active`, [riderId])).rows[0];
    if (!login) return "Pick an active transporter.";
  }
  const routeMaster = routeId === null ? null
    : (await c.query<{ m: string | null }>(`select transporter_id as m from route_order_route where id = $1`, [routeId])).rows[0]?.m ?? null;
  const master = login?.transporter_id ?? routeMaster;
  type V = { id: string; transporter_id: string; vehicle_no: string; driver_name: string | null; driver_phone: string | null };
  const from = (v: V): TripVehicle => ({ vehicleNo: v.vehicle_no, vehicleId: v.id, driverName: v.driver_name, driverPhone: v.driver_phone });
  const cols = `id, transporter_id, vehicle_no, driver_name, driver_phone`;
  if (vehicleId) {
    const v = (await c.query<V>(`select ${cols} from transporter_vehicle where id = $1 and active`, [vehicleId])).rows[0];
    if (!v) return "That vehicle is no longer in the Transport master.";
    if (login?.transporter_id && v.transporter_id !== login.transporter_id) return `Vehicle ${v.vehicle_no} belongs to another transporter.`;
    return from(v);
  }
  const no = typed?.trim().toUpperCase() || null;
  if (master) {
    const list = (await c.query<V>(`select ${cols} from transporter_vehicle where transporter_id = $1 and active order by vehicle_no`, [master])).rows;
    const norm = (x: string) => x.replace(/[^A-Z0-9]/gi, "").toUpperCase();
    const match = no ? list.find((v) => norm(v.vehicle_no) === norm(no)) : list.length === 1 ? list[0] : undefined;
    if (match) return from(match);
  }
  return { vehicleNo: no || login?.vehicle_no || null, vehicleId: null, driverName: null, driverPhone: null };
}

export interface TripInput {
  date: string;
  routeId: number | null;
  routeName: string;
  orderUids: string[];
  transporterId: number | null;
  vehicleNo: string | null;
  /** a vehicle of the Transport master; wins over vehicleNo */
  vehicleId?: string | null;
  notes: string | null;
}

/** Plans a trip: the orders as stops, in the order given. */
export async function createTrip(input: TripInput, who: string, opts: { confirmed?: boolean } = {}): Promise<Result<{ id: number }>> {
  // a trip Logistics plans by hand is confirmed as it is made; one made when MIS sends the day waits for Logistics
  const confirmed = opts.confirmed ?? true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return { ok: false, error: "Pick the day." };
  const uids = [...new Set(input.orderUids)];
  const ordered = await byRoadFromPlant(uids);
  return tx(async (c) => {
    const bad = await checkOrders(c, uids, null);
    if (bad) return { ok: false as const, error: bad };
    const tr = await tripVehicle(c, input.transporterId, input.routeId, input.vehicleId, input.vehicleNo);
    if (typeof tr === "string") return { ok: false as const, error: tr };
    const { rows } = await c.query<{ id: number }>(
      `insert into dist_trip (trip_date, route_id, route_name, transporter_id, vehicle_no, vehicle_id, driver_name, driver_phone, notes, created_by, dispatched_at, dispatched_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, case when $11::boolean then now() end, case when $11::boolean then $10 end) returning id`,
      [input.date, input.routeId, input.routeName.trim().slice(0, 80) || "Trip", input.transporterId,
        tr.vehicleNo, tr.vehicleId, tr.driverName, tr.driverPhone, input.notes?.trim().slice(0, 300) || null, who, confirmed],
    );
    const id = rows[0].id;
    // the stops in the shortest way round from the plant by road (byRoadFromPlant); the office can still reorder them
    let seq = 0;
    for (const uid of ordered) await c.query(`insert into dist_trip_stop (trip_id, order_uid, seq) values ($1, $2, $3)`, [id, uid, ++seq]);
    return { ok: true as const, id };
  }).then(async (r) => {
    if (r.ok && input.transporterId && confirmed) await tellTransporter(input.transporterId, r.id);
    return r;
  });
}

async function tellTransporter(riderId: number, tripId: number) {
  const t = await getTrip(tripId);
  if (!t) return;
  try {
    await pushToRole("rider", riderId, {
      title: "New trip",
      body: `${t.route}, ${t.date}: ${t.stops.length} ${t.stops.length === 1 ? "stop" : "stops"}.`,
      data: { type: "trip", tripId: String(tripId) },
    });
  } catch {}
}

/** Changes a planned trip: transporter, vehicle, notes, and its stops (their order; orders added or taken off). */
export async function updateTrip(
  id: number, input: Omit<TripInput, "date" | "routeId" | "routeName"> & { routeName?: string }, who: string,
  opts: { reconfirm?: boolean } = {},
): Promise<Result> {
  const uids = [...new Set(input.orderUids)];
  let newTransporter: number | null = null;
  let confirmed = false;
  const r = await tx(async (c) => {
    const t = (await c.query<{ status: string; transporter_id: number | null; dispatched_at: string | null; route_id: number | null }>(
      `select status, transporter_id, dispatched_at, route_id from dist_trip where id = $1 for update`, [id])).rows[0];
    if (!t) return { ok: false as const, error: "That trip no longer exists." };
    if (t.status !== "planned") return { ok: false as const, error: "Only a trip that has not started can be changed." };
    const bad = await checkOrders(c, uids, id);
    if (bad) return { ok: false as const, error: bad };
    const tr = await tripVehicle(c, input.transporterId, t.route_id, input.vehicleId, input.vehicleNo);
    if (typeof tr === "string") return { ok: false as const, error: tr };
    await c.query(
      `update dist_trip set transporter_id = $2, vehicle_no = $3, vehicle_id = $4, driver_name = $5, driver_phone = $6,
              notes = $7, route_name = coalesce($8, route_name), updated_at = now() where id = $1`,
      [id, input.transporterId, tr.vehicleNo, tr.vehicleId, tr.driverName, tr.driverPhone,
        input.notes?.trim().slice(0, 300) || null, input.routeName?.trim().slice(0, 80) || null],
    );
    // different stops, a different load: it has to be accepted again
    const had = (await c.query<{ uid: string }>(`select order_uid as uid from dist_trip_stop where trip_id = $1`, [id])).rows.map((x) => x.uid);
    if (had.length !== uids.length || had.some((u) => !uids.includes(u))) {
      await c.query(`update dist_trip set loaded_at = null, loaded_by = null, loaded = null where id = $1`, [id]);
      // orders added when MIS sends more: Logistics confirms the trip again
      if (opts.reconfirm) await c.query(`update dist_trip set dispatched_at = null, dispatched_by = null where id = $1`, [id]);
    }
    confirmed = (await c.query<{ d: string | null }>(`select dispatched_at as d from dist_trip where id = $1`, [id])).rows[0]?.d != null;
    await c.query(`delete from dist_trip_stop where trip_id = $1 and not (order_uid = any($2::uuid[]))`, [id, uids]);
    let seq = 0;
    for (const uid of uids) {
      await c.query(
        `insert into dist_trip_stop (trip_id, order_uid, seq) values ($1, $2, $3)
         on conflict (order_uid) do update set seq = excluded.seq, updated_at = now()`,
        [id, uid, ++seq],
      );
    }
    if (input.transporterId && input.transporterId !== t.transporter_id) newTransporter = input.transporterId;
    void who;
    return { ok: true as const };
  });
  if (r.ok && newTransporter && confirmed) await tellTransporter(newTransporter, id);
  return r;
}

/**
 * Logistics confirms the dispatch: the trip (its transporter, vehicle, stops and load) is right, and goes to the
 * transporter's Gaia Delivery app, who is told by push. Only a planned trip with a transporter and stops.
 */
export async function confirmDispatch(id: number, who: string): Promise<Result> {
  const r = await tx(async (c) => {
    const t = (await c.query<{ status: string; transporter_id: number | null; dispatched_at: string | null; route_name: string }>(
      `select status, transporter_id, dispatched_at, route_name from dist_trip where id = $1 for update`, [id])).rows[0];
    if (!t) return { ok: false as const, error: "That trip no longer exists." };
    if (t.status !== "planned") return { ok: false as const, error: "Only a trip that has not started can be dispatched." };
    if (t.dispatched_at) return { ok: true as const, rider: null };
    if (!t.transporter_id) return { ok: false as const, error: "Pick a transporter for this trip first." };
    if (!(await c.query(`select 1 from dist_trip_stop where trip_id = $1`, [id])).rows.length) return { ok: false as const, error: "This trip has no stops." };
    await c.query(`update dist_trip set dispatched_at = now(), dispatched_by = $2, updated_at = now() where id = $1`, [id, who]);
    await c.query(
      `insert into master_audit (actor, slug, record_id, action, summary, before, after) values ($1, 'tripDispatch', $2, 'update', $3, null, null)`,
      [who, String(id), `Dispatch confirmed: ${t.route_name}`],
    );
    return { ok: true as const, rider: t.transporter_id };
  });
  if (!r.ok) return r;
  if (r.rider) await tellTransporter(r.rider, id);
  return { ok: true };
}

/** Calls a trip off: its orders come off it (and can go on another). A trip on the road keeps what was delivered. */
export async function cancelTrip(id: number, who: string): Promise<Result> {
  return tx(async (c) => {
    const t = (await c.query<{ status: string }>(`select status from dist_trip where id = $1 for update`, [id])).rows[0];
    if (!t) return { ok: false as const, error: "That trip no longer exists." };
    if (t.status === "completed" || t.status === "cancelled") return { ok: false as const, error: `The trip is already ${t.status}.` };
    if (t.status === "on_the_way" && (await c.query(`select 1 from dist_trip_stop where trip_id = $1 and status <> 'pending'`, [id])).rows.length) {
      return { ok: false as const, error: "Some stops are already done. End the trip from the app, or mark the rest as not delivered." };
    }
    await c.query(`delete from dist_trip_stop where trip_id = $1`, [id]);
    await c.query(`update dist_trip set status = 'cancelled', notes = concat_ws(' · ', notes, $2::text), updated_at = now() where id = $1`, [id, `Cancelled by ${who}`]);
    return { ok: true as const };
  });
}

// ------------------------------------------------------------------------------------------------ transporter actions

/** { lat, lng } from a request body, or nulls when missing / out of range. */
export function position(b: unknown): { lat: number | null; lng: number | null } {
  const x = (b ?? {}) as { lat?: unknown; lng?: unknown };
  const lat = Number(x.lat), lng = Number(x.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && x.lat !== null && x.lng !== null
    ? { lat, lng } : { lat: null, lng: null };
}

type Pos = { lat: number | null; lng: number | null };
const okPos = (p: Pos) => p.lat !== null && p.lng !== null && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;

/** The transporter's trips: today's and later ones still to run, plus the last week's finished ones. */
export async function transporterTrips(riderId: number): Promise<Trip[]> {
  return (await query<Omit<Trip, "qty" | "total">>(
    `${TRIP_SELECT}
      where t.transporter_id = $1 and t.status <> 'cancelled' and t.dispatched_at is not null
        and (t.status in ('planned', 'on_the_way') or t.trip_date >= (now() at time zone 'Asia/Kolkata')::date - 7)
      order by (t.status = 'on_the_way') desc, (t.status = 'planned') desc, t.trip_date, t.id`,
    [riderId],
  )).map(finish);
}

const NOT_DISPATCHED = "Logistics has not confirmed this trip yet.";

export async function startTrip(riderId: number, tripId: number, pos: Pos): Promise<Result> {
  const r = await tx(async (c) => {
    const t = (await c.query<{ status: string; transporter_id: number | null; loaded_at: string | null; dispatched_at: string | null }>(
      `select status, transporter_id, loaded_at, dispatched_at from dist_trip where id = $1 for update`, [tripId])).rows[0];
    if (!t || t.transporter_id !== riderId) return { ok: false as const, error: "This trip is not yours." };
    if (t.status !== "planned") return { ok: false as const, error: t.status === "on_the_way" ? "The trip has already started." : `The trip is ${t.status}.` };
    if (!t.dispatched_at) return { ok: false as const, error: NOT_DISPATCHED };
    if (!t.loaded_at) return { ok: false as const, error: "Accept the load first: check that everything shown is on the vehicle." };
    // another trip still on the road must end first
    if ((await c.query(`select 1 from dist_trip where transporter_id = $1 and status = 'on_the_way'`, [riderId])).rows.length) {
      return { ok: false as const, error: "Finish your trip on the road first." };
    }
    const stops = (await c.query<{ order_uid: string }>(`select order_uid from dist_trip_stop where trip_id = $1 and status = 'pending' order by seq`, [tripId])).rows;
    if (!stops.length) return { ok: false as const, error: "This trip has no stops." };
    await c.query(
      `update dist_trip set status = 'on_the_way', started_at = now(), start_lat = $2, start_lng = $3, updated_at = now() where id = $1`,
      [tripId, okPos(pos) ? pos.lat : null, okPos(pos) ? pos.lng : null],
    );
    const name = (await c.query<{ name: string; vehicle_no: string | null }>(`select r.name, t.vehicle_no from shop_rider r, dist_trip t where r.id = $1 and t.id = $2`, [riderId, tripId])).rows[0];
    for (const s of stops) await event(c, s.order_uid, "dispatched", name?.name ?? "Transporter", "transporter", name?.vehicle_no ? `Vehicle ${name.vehicle_no}` : null);
    return { ok: true as const, uids: stops.map((s) => s.order_uid) };
  });
  if (!r.ok) return r;
  // the first stop is out for delivery at once; the others are dispatched, with how many stops come before theirs
  await tellOrders(r.uids, (o) => {
    const before = r.uids.indexOf(o.uid);
    return before === 0
      ? { title: `Order ${o.orderId} is out for delivery`, body: "The truck has left Gaia Plant, Tum Gaon and yours is the next stop. Track it in the app." }
      : { title: `Order ${o.orderId} dispatched`, body: `The truck has left Gaia Plant, Tum Gaon: ${before} ${before === 1 ? "stop" : "stops"} before yours. Track it in the app.` };
   }, TRUCK_STEP);
  return { ok: true };
}

/**
 * The handover at the plant: the transporter accepts that the trip's load, as shown in the app, is on the vehicle. Kept
 * with the trip (who, when, what) and in the audit log; from then the load is the transporter's. Only a planned trip.
 */
export async function acceptLoad(riderId: number, tripId: number, load: unknown): Promise<Result> {
  return tx(async (c) => {
    const t = (await c.query<{ status: string; transporter_id: number | null; loaded_at: string | null; dispatched_at: string | null }>(
      `select status, transporter_id, loaded_at, dispatched_at from dist_trip where id = $1 for update`, [tripId])).rows[0];
    if (!t || t.transporter_id !== riderId) return { ok: false as const, error: "This trip is not yours." };
    if (t.status !== "planned") return { ok: false as const, error: "The load can only be accepted before the trip starts." };
    if (!t.dispatched_at) return { ok: false as const, error: NOT_DISPATCHED };
    if (t.loaded_at) return { ok: true as const };
    const name = (await c.query<{ name: string }>(`select name from shop_rider where id = $1`, [riderId])).rows[0]?.name ?? "Transporter";
    const snapshot = JSON.stringify(Array.isArray(load) ? load.slice(0, 300) : []);
    await c.query(`update dist_trip set loaded_at = now(), loaded_by = $2, loaded = $3::jsonb, updated_at = now() where id = $1`, [tripId, name, snapshot]);
    await c.query(
      `insert into master_audit (actor, slug, record_id, action, summary, before, after) values ($1, 'tripLoad', $2, 'update', 'Load accepted at the plant', null, $3::jsonb)`,
      [`${name} (Gaia Delivery app)`, String(tripId), snapshot],
    );
    return { ok: true as const };
  });
}

/** One stop done: delivered (who received it) or not delivered (why). */
export async function finishStop(
  riderId: number,
  stopId: number,
  input: { delivered: boolean; receivedBy?: string | null; note?: string | null; code?: string | null; legacy?: boolean } & Pos,
): Promise<Result> {
  const r = await tx(async (c) => {
    const s = (await c.query<{ order_uid: string; status: string; trip_status: string; transporter_id: number | null; flat: number | null; flng: number | null; name: string; code: string | null; photo: boolean }>(
      `select s.order_uid, s.status, t.status as trip_status, t.transporter_id, f.latitude::float as flat, f.longitude::float as flng, r.name,
              b.delivery_code as code,
              exists (select 1 from app_photo p where p.kind = 'delivery_trade' and p.ref = s.order_uid::text and p.created_at >= coalesce(t.started_at, t.created_at)) as photo
         from dist_trip_stop s join dist_trip t on t.id = s.trip_id join fp_booking_order b on b.uid = s.order_uid
         join fp_firm f on f.uid = b.from_firm_uid left join shop_rider r on r.id = t.transporter_id
        where s.id = $1 for update of s`,
      [stopId],
    )).rows[0];
    if (!s || s.transporter_id !== riderId) return { ok: false as const, error: "This stop is not on your trip." };
    if (s.trip_status !== "on_the_way") return { ok: false as const, error: "Start the trip first." };
    if (s.status !== "pending") return { ok: false as const, error: "This stop is already done." };
    const note = input.note?.trim().slice(0, 300) || null;
    if (!input.delivered && !note) return { ok: false as const, error: "Say why it was not delivered." };
    // delivered needs proof: the buyer's delivery code, or a photo taken at the stop - the transporter chooses
    const code = input.code?.replace(/\D/g, "") || null;
    if (input.delivered && code && code !== s.code) return { ok: false as const, error: "That delivery code is wrong. Check it with the buyer, or take a photo instead." };
    const proof = input.delivered ? [code ? "code" : null, s.photo ? "photo" : null].filter(Boolean).join("+") || null : null;
    // Delivery app 1.0.9 and older cannot send proof (it asks for the photo after): accepted until every phone is updated
    if (input.delivered && !proof && !input.legacy) return { ok: false as const, error: "Enter the buyer's delivery code, or take a photo of the delivery." };
    const gap = okPos(input) && s.flat !== null && s.flng !== null ? Math.round(haversine({ lat: input.lat!, lng: input.lng! }, { lat: s.flat, lng: s.flng })) : null;
    await c.query(
      `update dist_trip_stop set status = $2, delivered_at = now(), lat = $3, lng = $4, gap_m = $5, received_by = $6, note = $7, proof = $8, updated_at = now() where id = $1`,
      [stopId, input.delivered ? "delivered" : "not_delivered", okPos(input) ? input.lat : null, okPos(input) ? input.lng : null, gap,
        input.receivedBy?.trim().slice(0, 80) || null, note, proof],
    );
    const received = input.receivedBy?.trim() ? `Received by ${input.receivedBy.trim().slice(0, 80)}` : null;
    const proved = proof === "code+photo" ? "Delivery code checked, photo taken" : proof === "code" ? "Delivery code checked" : proof === "photo" ? "Photo taken" : null;
    await event(c, s.order_uid, input.delivered ? "delivered" : "not_delivered", s.name ?? "Transporter", "transporter",
      input.delivered ? [received, proved].filter(Boolean).join(". ") || null : note);
    // the truck heads for the next stop: that order is now out for delivery
    const next = (await c.query<{ order_uid: string }>(
      `select x.order_uid from dist_trip_stop x where x.trip_id = (select trip_id from dist_trip_stop where id = $1) and x.status = 'pending' order by x.seq limit 1`,
      [stopId],
    )).rows[0]?.order_uid ?? null;
    return { ok: true as const, uid: s.order_uid, received, note, next };
  });
  if (!r.ok) return r;
  await tellOrders([r.uid], (o) => input.delivered
    ? { title: `Order ${o.orderId} delivered`, body: `${r.received ? `${r.received}. ` : ""}Thank you!` }
    : { title: `Order ${o.orderId} not delivered`, body: r.note ?? "The transporter could not deliver it. Gaia will contact you." }, TRUCK_STEP);
  if (r.next) await tellOrders([r.next], (o) => ({ title: `Order ${o.orderId} is out for delivery`, body: "Yours is the truck's next stop. Track it in the app." }), TRUCK_STEP);
  return { ok: true };
}

/** The trip is over. Stops not done by then are recorded as not delivered ("Not visited"); their buyers are told. */
export async function endTrip(riderId: number, tripId: number, pos: Pos): Promise<Result> {
  const r = await tx(async (c) => {
    const t = (await c.query<{ status: string; transporter_id: number | null; name: string | null }>(
      `select t.status, t.transporter_id, r.name from dist_trip t left join shop_rider r on r.id = t.transporter_id where t.id = $1 for update of t`,
      [tripId],
    )).rows[0];
    if (!t || t.transporter_id !== riderId) return { ok: false as const, error: "This trip is not yours." };
    if (t.status !== "on_the_way") return { ok: false as const, error: "This trip is not on the road." };
    const left = (await c.query<{ id: number; order_uid: string }>(`select id, order_uid from dist_trip_stop where trip_id = $1 and status = 'pending'`, [tripId])).rows;
    for (const s of left) {
      await c.query(`update dist_trip_stop set status = 'not_delivered', note = 'Not visited', delivered_at = now(), updated_at = now() where id = $1`, [s.id]);
      await event(c, s.order_uid, "not_delivered", t.name ?? "Transporter", "transporter", "Not visited");
    }
    await c.query(
      `update dist_trip set status = 'completed', ended_at = now(), end_lat = $2, end_lng = $3, updated_at = now() where id = $1`,
      [tripId, okPos(pos) ? pos.lat : null, okPos(pos) ? pos.lng : null],
    );
    return { ok: true as const, missed: left.map((s) => s.order_uid) };
  });
  if (!r.ok) return r;
  await tellOrders(r.missed, (o) => ({ title: `Order ${o.orderId} not delivered`, body: "The truck could not reach you on this trip. Gaia will contact you." }), TRUCK_STEP);
  return { ok: true };
}

// ------------------------------------------------------------------------------------------------ the buyer's view


export interface OrderTracking {
  /** older app builds: dispatched covers both dispatched and out for delivery */
  stage: "placed" | "confirmed" | "dispatched" | "delivered" | "not_delivered" | "cancelled";
  /** the full road (OrderStep) */
  step: OrderStep;
  /** where the goods leave from (the plant), for the buyer's map */
  from: { name: string; lat: number; lng: number };
  trip: {
    id: number;
    route: string;
    status: TripStatus;
    vehicleNo: string | null;
    transporter: { name: string; phone: string } | null;
    /** the truck, while the trip is on the road */
    truck: { lat: number; lng: number; at: string } | null;
    /** out for delivery: how far the truck is from this buyer, by road (Ola), else in a straight line (road false) */
    away: { metres: number; road: boolean } | null;
    startedAt: string | null;
    /** when the truck headed for this stop: the stop before it done, or the trip's start for the first stop */
    outForDeliveryAt: string | null;
    stopsBefore: number;
    stop: { status: StopStatus; deliveredAt: string | null; receivedBy: string | null; note: string | null };
  } | null;
}

/** Where each order is on the road, for the buyer's app (one query for the whole list). */
export async function trackingOf(orderUids: string[]): Promise<Map<string, OrderTracking>> {
  const out = new Map<string, OrderTracking>();
  if (!orderUids.length) return out;
  const rows = await query<{
    uid: string; ostatus: string; trip_id: number | null; route: string | null; tstatus: TripStatus | null; vehicle: string | null; name: string | null; phone: string | null;
    lat: number | null; lng: number | null; loc_at: Date | null; started_at: Date | null; status: StopStatus | null; delivered_at: Date | null;
    received_by: string | null; note: string | null; before: number | null; prev_done: Date | null; flat: number | null; flng: number | null;
  }>(
    `select b.uid, b.status as ostatus, t.id as trip_id, t.route_name as route, t.status as tstatus, t.vehicle_no as vehicle, r.name, r.phone, r.lat, r.lng,
            r.location_at as loc_at, t.started_at, s.status, s.delivered_at, s.received_by, s.note,
            (select count(*)::int from dist_trip_stop x where x.trip_id = t.id and x.seq < s.seq and x.status = 'pending') as before,
            (select max(x.delivered_at) from dist_trip_stop x where x.trip_id = t.id and x.seq < s.seq) as prev_done,
            f.latitude as flat, f.longitude as flng
       from fp_booking_order b
       left join fp_firm f on f.uid = b.from_firm_uid
       left join dist_trip_stop s on s.order_uid = b.uid
       left join dist_trip t on t.id = s.trip_id
       left join shop_rider r on r.id = t.transporter_id
      where b.uid = any($1::uuid[])`,
    [orderUids],
  );
  for (const s of rows) {
    const st = s.ostatus.toLowerCase();
    const stage: OrderTracking["stage"] = /cancel|reject/.test(st) ? "cancelled"
      : s.status === "delivered" ? "delivered"
        : s.status === "not_delivered" ? "not_delivered"
          : s.tstatus === "on_the_way" ? "dispatched"
            : st === "confirmed" ? "confirmed" : "placed";
    // the same, with the truck's road split: left the plant (dispatched), then heading for this stop (out for delivery)
    const step: OrderStep = stage === "dispatched" ? ((s.before ?? 0) === 0 ? "out_for_delivery" : "dispatched") : stage;
    const startedMs = s.started_at ? new Date(s.started_at).getTime() : null;
    const prevMs = s.prev_done ? new Date(s.prev_done).getTime() : null;
    const outMs = step === "out_for_delivery" || stage === "delivered" || stage === "not_delivered"
      ? (prevMs !== null && startedMs !== null ? Math.max(prevMs, startedMs) : startedMs)
      : null;
    // the truck is shown only while it is on the way to this stop and its position is fresh
    const live = s.tstatus === "on_the_way" && s.status === "pending" && s.lat !== null && s.lng !== null && !!s.loc_at && Date.now() - new Date(s.loc_at).getTime() < 30 * 60_000;
    out.set(s.uid, {
      stage,
      step,
      from: plant(),
      trip: s.trip_id === null ? null : {
        id: s.trip_id,
        route: s.route ?? "",
        status: s.tstatus!,
        vehicleNo: s.vehicle,
        transporter: s.name ? { name: s.name, phone: s.phone ?? "" } : null,
        truck: live ? { lat: s.lat!, lng: s.lng!, at: new Date(s.loc_at!).toISOString() } : null,
        away: null,
        startedAt: s.started_at ? new Date(s.started_at).toISOString() : null,
        outForDeliveryAt: outMs !== null ? new Date(outMs).toISOString() : null,
        stopsBefore: s.before ?? 0,
        stop: { status: s.status!, deliveredAt: s.delivered_at ? new Date(s.delivered_at).toISOString() : null, receivedBy: s.received_by, note: s.note },
      },
    });
  }
  // out for delivery: how far the truck is from the buyer
  await Promise.all(rows.map(async (s) => {
    const t = out.get(s.uid);
    if (t?.step !== "out_for_delivery" || !t.trip?.truck || s.flat === null || s.flng === null || (s.flat === 0 && s.flng === 0)) return;
    t.trip.away = await truckAway(t.trip.id, t.trip.truck, { lat: s.flat, lng: s.flng });
  }));
  return out;
}

/** Road distances from the truck to a stop, kept two minutes per truck position (the app looks every 30 s). */
const awayKept = new Map<string, { at: number; v: { metres: number; road: boolean } }>();

export async function truckAway(tripId: number, truck: { lat: number; lng: number }, to: { lat: number; lng: number }): Promise<{ metres: number; road: boolean }> {
  const k = `${tripId}|${truck.lat.toFixed(4)},${truck.lng.toFixed(4)}|${to.lat.toFixed(5)},${to.lng.toFixed(5)}`;
  const kept = awayKept.get(k);
  if (kept && Date.now() - kept.at < 120_000) return kept.v;
  let v = { metres: Math.round(haversine(truck, to)), road: false };
  if (olaEnabled()) {
    // never hold up the order list for long: give Ola 4 s, else the straight line
    const r = await Promise.race([olaRoute(truck, to).catch(() => null), new Promise<null>((ok) => setTimeout(() => ok(null), 4000))]);
    if (r && r.distanceM > 0) v = { metres: Math.round(r.distanceM), road: true };
  }
  if (awayKept.size > 500) awayKept.clear();
  awayKept.set(k, { at: Date.now(), v });
  return v;
}

// ------------------------------------------------------------------------------------------------ routes map

export interface RouteCustomer { name: string; channel: string; lat: number | null; lng: number | null; code: string | null }
export interface RouteOnMap { id: number; name: string; transporter: string | null; customers: RouteCustomer[] }

/**
 * Every route of the Route sheet with its customers and their map pins (from Customer Masters, i.e. the Recibo data):
 * the route's parties linked to an active customer, in the shortest order from the plant. Outlets not linked to one, or
 * whose customer is inactive, are left out - they have no pin to check.
 */
export async function routesOnMap(): Promise<RouteOnMap[]> {
  const rows = await query<{ route_id: number; route: string; transporter: string | null; name: string; channel: string; code: string | null; lat: number | null; lng: number | null }>(
    `select r.id as route_id, r.name as route, tr.name as transporter, coalesce(f.name, p.name) as name, p.channel, f.firm_code as code,
            case when f.latitude::float between 6 and 37 and f.longitude::float between 68 and 98 then f.latitude::float end as lat,
            case when f.latitude::float between 6 and 37 and f.longitude::float between 68 and 98 then f.longitude::float end as lng
       from route_order_route r
       left join transporter tr on tr.id = r.transporter_id
       -- only outlets that are an active customer in Customer Masters (the pins come from there)
       left join (route_order_party p join fp_firm f on f.uid = p.firm_uid and f.active = 1) on p.route_id = r.id and p.active
      order by r.sort nulls last, r.id, p.name`,
  );
  const out = new Map<number, RouteOnMap>();
  for (const x of rows) {
    const r = out.get(x.route_id) ?? { id: x.route_id, name: x.route, transporter: x.transporter, customers: [] };
    if (x.name) r.customers.push({ name: x.name, channel: x.channel, code: x.code, lat: x.lat, lng: x.lng });
    out.set(x.route_id, r);
  }
  return [...out.values()].map((r) => ({ ...r, customers: orderFromPlant(r.customers) }));
}

/** Valid map pins only (Customer Masters keeps a few 0,0 or swapped ones). */
const PIN = (col: string) => `case when ${col}.latitude::float between 6 and 37 and ${col}.longitude::float between 68 and 98`;

/**
 * Orders in the shortest way round from the plant by road (their customers' pins); orders whose customer has no pin go
 * last, as given. Falls back to straight-line order when Ola can't say.
 */
async function byRoadFromPlant(uids: string[]): Promise<string[]> {
  const pins = await query<{ uid: string; lat: number | null; lng: number | null }>(
    `select b.uid, ${PIN("f")} then f.latitude::float end as lat, ${PIN("f")} then f.longitude::float end as lng
       from fp_booking_order b join fp_firm f on f.uid = b.from_firm_uid where b.uid = any($1::uuid[])`,
    [uids],
  );
  const at = new Map(pins.map((p) => [p.uid, p]));
  const pinned = uids.filter((u) => at.get(u)?.lat != null);
  const rest = uids.filter((u) => at.get(u)?.lat == null);
  if (pinned.length < 2) return [...pinned, ...rest];
  const plan = await roadPlan(plant(), pinned.map((u) => ({ lat: at.get(u)!.lat!, lng: at.get(u)!.lng! })));
  return [...plan.order.map((i) => pinned[i]), ...rest];
}

/**
 * The road a new trip would take (Plan): the orders in the shortest way round from the plant by road (those without a
 * pin last), with the road's path, length and driving time. Null when none of them has a pin.
 */
export async function previewTripRoad(uids: string[]): Promise<{ order: string[]; path: LngLat[]; metres: number; seconds: number; road: boolean } | null> {
  const pins = await query<{ uid: string; lat: number | null; lng: number | null }>(
    `select b.uid, ${PIN("f")} then f.latitude::float end as lat, ${PIN("f")} then f.longitude::float end as lng
       from fp_booking_order b join fp_firm f on f.uid = b.from_firm_uid where b.uid = any($1::uuid[])`,
    [uids],
  );
  const at = new Map(pins.map((p) => [p.uid, p]));
  const pinned = uids.filter((u) => at.get(u)?.lat != null);
  if (!pinned.length) return null;
  const plan = await roadPlan(plant(), pinned.map((u) => ({ lat: at.get(u)!.lat!, lng: at.get(u)!.lng! })));
  return {
    order: [...plan.order.map((i) => pinned[i]), ...uids.filter((u) => at.get(u)?.lat == null)],
    path: plan.path, metres: Math.round(plan.metres), seconds: Math.round(plan.seconds), road: plan.road,
  };
}

/** One route's outlets on the map in their road order from the plant, with the road path through them. */
export async function routeRoadPlan(routeId: number): Promise<{ customers: RouteCustomer[]; plan: RoadPlan } | null> {
  const r = (await routesOnMap()).find((x) => x.id === routeId);
  if (!r) return null;
  const pinned = r.customers.filter((c) => c.lat !== null && c.lng !== null);
  const plan = await roadPlan(plant(), pinned.map((c) => ({ lat: c.lat!, lng: c.lng! })));
  return { customers: [...plan.order.map((i) => pinned[i]), ...r.customers.filter((c) => c.lat === null)], plan };
}

/** A trip's road path from the plant through its stops in their order. */
export const tripRoadPath = (t: Trip) =>
  roadThrough(t.origin, t.stops.filter((s) => s.lat !== null && s.lng !== null).map((s) => ({ lat: s.lat!, lng: s.lng! })));

// ------------------------------------------------------------------------------------------ trips when MIS sends

export interface AutoTrip { route: string; tripId: number; stops: number; joined: boolean }

/**
 * After MIS sends a day to Logistics: the sent orders not on a trip yet go route by route to each route's Gaia Delivery
 * app login (route_order_route.rider_id). A route whose trip for that day has not started gets the new orders added at
 * its end; otherwise it gets a new trip, its stops in the shortest way round from the plant by road. A route with no
 * login is left for Dispatch to plan by hand. These trips wait for Logistics to confirm the dispatch (confirmDispatch);
 * only then does the login see the trip and hear of it by push.
 */
export async function autoTrips(date: string, uids: string[], who: string): Promise<{ trips: AutoTrip[]; manual: string[]; errors: string[] }> {
  const out = { trips: [] as AutoTrip[], manual: [] as string[], errors: [] as string[] };
  if (!uids.length) return out;
  const rows = await query<{ uid: string; routeId: number | null; route: string; rider: number | null }>(
    `select b.uid, rr.id as "routeId", ${ROUTE_NAME} as route, rr.rider_id as rider
       from fp_booking_order b
       join fp_firm f on f.uid = b.from_firm_uid
       ${ROUTE_JOIN}
      where b.uid = any($1::uuid[]) and lower(b.status) = 'confirmed'
        and not exists (select 1 from dist_trip_stop s where s.order_uid = b.uid)
      order by ${ROUTE_NAME}`,
    [uids],
  );
  const groups = new Map<string, { routeId: number | null; route: string; rider: number | null; uids: string[] }>();
  for (const r of rows) {
    const key = `${r.routeId ?? r.route}:${r.rider ?? ""}`;
    const g = groups.get(key) ?? { routeId: r.routeId, route: r.route, rider: r.rider, uids: [] };
    g.uids.push(r.uid);
    groups.set(key, g);
  }
  for (const g of groups.values()) {
    if (!g.rider || g.routeId === null) { if (!out.manual.includes(g.route)) out.manual.push(g.route); continue; }
    const open = await one<{ id: number; vehicle_no: string | null; vehicle_id: string | null; notes: string | null }>(
      `select id, vehicle_no, vehicle_id, notes from dist_trip where trip_date = $1::date and route_id = $2 and transporter_id = $3 and status = 'planned' order by id desc limit 1`,
      [date, g.routeId, g.rider],
    );
    if (open) {
      const have = (await query<{ uid: string }>(`select order_uid as uid from dist_trip_stop where trip_id = $1 order by seq`, [open.id])).map((x) => x.uid);
      const add = await byRoadFromPlant(g.uids);
      const r = await updateTrip(open.id, { orderUids: [...have, ...add], transporterId: g.rider, vehicleNo: open.vehicle_no, vehicleId: open.vehicle_id, notes: open.notes }, who, { reconfirm: true });
      if (r.ok) out.trips.push({ route: g.route, tripId: open.id, stops: have.length + add.length, joined: true });
      else out.errors.push(`${g.route}: ${r.error}`);
    } else {
      const r = await createTrip({ date, routeId: g.routeId, routeName: g.route, orderUids: g.uids, transporterId: g.rider, vehicleNo: null, notes: "Made when MIS sent the day" }, who, { confirmed: false });
      if (r.ok) out.trips.push({ route: g.route, tripId: r.id, stops: g.uids.length, joined: false });
      else out.errors.push(`${g.route}: ${r.error}`);
    }
  }
  return out;
}
