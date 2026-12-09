import "server-only";
import { one, query } from "@/lib/db";

/**
 * Chains: a customer with several stores billed together (D-Mart / Avenue Supermarts, Anantra Mart, Shree Mega Mart ...).
 * Found automatically: two or more customers whose Tally ledger is the same are one chain, named after that ledger. Each
 * store stays its own customer - it orders on its own and gets its own bill (its own address) - and every bill goes
 * to the chain's one ledger.
 */

/** The Tally ledger a customer is billed to: its own, else the Route sheet's. */
export const LEDGER_OF = (f: string) =>
  `coalesce(nullif(trim(${f}.tally_name), ''), (select nullif(trim(rp.tally_ledger), '') from route_order_party rp where rp.firm_uid = ${f}.uid limit 1))`;

const LIVE = `lower(coalesce(b.status, '')) not in ('cancelled', 'rejected')`;

export interface ChainRow {
  ledger: string;
  stores: number;
  active: number;
  channels: string | null;
  priceList: string | null;
  orders90: number;
  value90: number;
  lastOrder: Date | null;
}

const CHAINED = `
  with keyed as (select f.uid, f.active, ${LEDGER_OF("f")} as ledger from fp_firm f),
  chains as (select ledger from keyed where ledger is not null group by ledger having count(*) filter (where active = 1) >= 2)`;

/** Every chain: two or more active customers on one Tally ledger. */
export async function listChains(): Promise<ChainRow[]> {
  return query<ChainRow>(
    `${CHAINED}
     select c.ledger, count(*)::int as stores, count(*) filter (where f.active = 1)::int as active,
            string_agg(distinct ch.channel, ', ') as channels,
            (select s.name from fp_slab_firm_mapping m join fp_slab s on s.uid = m.slab_uid and coalesce(s.active, 1) = 1
              where m.firm_uid = any(array_agg(f.uid)) group by s.name order by count(*) desc limit 1) as "priceList",
            (select count(*)::int from fp_booking_order b where b.from_firm_uid = any(array_agg(f.uid)) and ${LIVE} and b.booking_time > now() - interval '90 days') as orders90,
            (select coalesce(sum(b.total_cost), 0)::float from fp_booking_order b where b.from_firm_uid = any(array_agg(f.uid)) and ${LIVE} and b.booking_time > now() - interval '90 days') as value90,
            (select max(b.booking_time) from fp_booking_order b where b.from_firm_uid = any(array_agg(f.uid))) as "lastOrder"
       from chains c
       join keyed k on k.ledger = c.ledger
       join fp_firm f on f.uid = k.uid
       left join fp_channel ch on ch.uid = f.channel_uid
      group by c.ledger
      order by active desc, c.ledger`,
  );
}

/** The chain a customer belongs to, if any: its ledger and how many active stores share it. */
export async function chainOf(firmUid: string): Promise<{ ledger: string; stores: number } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(firmUid)) return null;
  const r = await one<{ ledger: string | null; stores: number }>(
    `with me as (select ${LEDGER_OF("f")} as ledger from fp_firm f where f.uid = $1)
     select me.ledger, (select count(*)::int from fp_firm f where f.active = 1 and ${LEDGER_OF("f")} = me.ledger) as stores from me`,
    [firmUid],
  );
  return r?.ledger && r.stores >= 2 ? { ledger: r.ledger, stores: r.stores } : null;
}

export interface ChainStore {
  uid: string;
  name: string;
  code: string;
  active: boolean;
  channel: string | null;
  address: string | null;
  city: string | null;
  phone: string | null;
  lat: number | null;
  lng: number | null;
  route: string | null;
  salesOfficer: string | null;
  salesOfficerUid: string | null;
  priceList: string | null;
  orders: number;
  value: number;
  orders90: number;
  value90: number;
  lastOrder: Date | null;
}

export interface ChainOrder {
  uid: string;
  orderId: number | null;
  at: Date;
  store: string;
  storeUid: string;
  retail: boolean;
  appKind: string | null;
  bookedBy: string | null;
  /** the order's notes ("Instamart PO ..." when placed from an Instamart PO) */
  notes: string | null;
  items: number;
  value: number;
  status: string;
  deliveryDate: string | null;
}

export interface ChainProfile {
  ledger: string;
  stores: ChainStore[];
  totals: { stores: number; active: number; orders: number; value: number; orders90: number; value90: number; lastOrder: Date | null };
  orders: ChainOrder[];
  /** month -> store -> value, last 6 months, for the stores side by side */
  months: Array<{ month: string; byStore: Record<string, number>; total: number }>;
}

/** One chain in full: its stores with their own figures, their orders together (store by store), month by month. */
export async function chainProfile(ledger: string): Promise<ChainProfile | null> {
  const stores = await query<ChainStore>(
    `select f.uid, f.name, f.firm_code as code, f.active = 1 as active, ch.channel, f.address, f.city, f.phone,
            nullif(f.latitude, 0)::float as lat, nullif(f.longitude, 0)::float as lng, bt.beat_name as route,
            nullif(trim(concat_ws(' ', so.first_name, so.last_name)), '') as "salesOfficer", so.uid as "salesOfficerUid",
            (select s.name from fp_slab_firm_mapping m join fp_slab s on s.uid = m.slab_uid where m.firm_uid = f.uid limit 1) as "priceList",
            (select count(*)::int from fp_booking_order b where b.from_firm_uid = f.uid and ${LIVE}) as orders,
            (select coalesce(sum(b.total_cost), 0)::float from fp_booking_order b where b.from_firm_uid = f.uid and ${LIVE}) as value,
            (select count(*)::int from fp_booking_order b where b.from_firm_uid = f.uid and ${LIVE} and b.booking_time > now() - interval '90 days') as orders90,
            (select coalesce(sum(b.total_cost), 0)::float from fp_booking_order b where b.from_firm_uid = f.uid and ${LIVE} and b.booking_time > now() - interval '90 days') as value90,
            (select max(b.booking_time) from fp_booking_order b where b.from_firm_uid = f.uid) as "lastOrder"
       from fp_firm f
       left join fp_channel ch on ch.uid = f.channel_uid
       left join fp_beat bt on bt.uid = f.beat_uid
       left join fp_staff so on so.uid = f.sales_contact_uid
      where ${LEDGER_OF("f")} = $1
      order by (f.active = 1) desc, f.name`,
    [ledger],
  );
  if (stores.filter((s) => s.active).length < 2) return null;
  const uids = stores.map((s) => s.uid);
  const [orders, monthly] = await Promise.all([
    query<ChainOrder>(
      `select b.uid, b.order_id as "orderId", b.booking_time as at, f.name as store, f.uid as "storeUid",
              coalesce(upper(ch.channel_code) = 'RT', false) as retail, b.app_kind as "appKind",
              nullif(trim(concat_ws(' ', st.first_name, st.last_name)), '') as "bookedBy", b.app_notes as notes,
              coalesce(b.total_item, 0)::int as items, coalesce(b.total_cost, 0)::float as value, b.status,
              to_char(b.delivery_date, 'YYYY-MM-DD') as "deliveryDate"
         from fp_booking_order b join fp_firm f on f.uid = b.from_firm_uid left join fp_channel ch on ch.uid = f.channel_uid
         left join fp_staff st on st.uid = b.staff_uid
        where b.from_firm_uid = any($1::uuid[])
        order by b.booking_time desc limit 300`,
      [uids],
    ),
    query<{ month: string; store: string; value: number }>(
      `select to_char(b.booking_time at time zone 'Asia/Kolkata', 'YYYY-MM') as month, b.from_firm_uid::text as store, sum(b.total_cost)::float as value
         from fp_booking_order b
        where b.from_firm_uid = any($1::uuid[]) and ${LIVE}
          and b.booking_time >= date_trunc('month', now() at time zone 'Asia/Kolkata') - interval '5 months'
        group by 1, 2 order by 1`,
      [uids],
    ),
  ]);
  const months = new Map<string, Record<string, number>>();
  for (const m of monthly) months.set(m.month, { ...(months.get(m.month) ?? {}), [m.store]: m.value });
  const sum = (k: "orders" | "value" | "orders90" | "value90") => stores.reduce((a, s) => a + s[k], 0);
  const last = stores.map((s) => s.lastOrder).filter((d): d is Date => !!d).sort((a, b) => +b - +a)[0] ?? null;
  return {
    ledger,
    stores,
    totals: { stores: stores.length, active: stores.filter((s) => s.active).length, orders: sum("orders"), value: sum("value"), orders90: sum("orders90"), value90: sum("value90"), lastOrder: last },
    orders,
    months: [...months].map(([month, byStore]) => ({ month, byStore, total: Object.values(byStore).reduce((a, v) => a + v, 0) })),
  };
}
