import "server-only";
import { query } from "@/lib/db";
import { activeScenarioId } from "@/lib/model/load";
import { labelOf, productLabels, skuNo, type ProductLabel } from "@/lib/products/names";

/**
 * The product cycle over a day or a period, for the Today page: milk collected > put into tanks > used in batches >
 * packed > sent out on trucks. Only quantities, no costs. Read from what each step's own page saved.
 */

export interface CycleSku { code: string; label: ProductLabel; packed: number; dispatched: number }

export interface CycleProduct {
  /** bulk product name; null for packed products with no bulk product of ours (bought in packed, or not linked) */
  name: string | null;
  unit: string;
  milk: number;
  batches: number;
  made: number;
  /** batches that used milk with no quantity made entered */
  notEntered: number;
  /** kg / L of the bulk product in the pieces packed */
  packed: number;
  skus: CycleSku[];
}

export interface CycleDay {
  day: string;
  collected: number; intoTanks: number; used: number; batches: number; packed: number; dispatched: number;
}

export interface Cycle {
  from: string;
  to: string;
  milk: { litres: number; farmers: number; fat: number | null; snf: number | null };
  tanks: { in: number; fromCollection: number; closing: number };
  production: { milk: number; batches: number; made: { unit: string; qty: number }[] };
  packing: { pieces: number; skus: number };
  dispatch: { orders: number; delivered: number; pieces: number };
  products: CycleProduct[];
  days: CycleDay[];
}

type DayQty = { day: string; qty: number };

export async function productCycle(from: string, to: string): Promise<Cycle> {
  const sc = await activeScenarioId();
  const [[milk], milkDays, tankDays, [closing], batches, packed, sent, sentDays, [orders], types, labels] = await Promise.all([
    query<{ litres: number; farmers: number; fat: number | null; snf: number | null }>(
      `select coalesce(sum(qty_litre), 0)::float8 as litres, count(distinct farmer_code)::int as farmers,
              (sum(qty_litre * fat_pct) / nullif(sum(qty_litre) filter (where fat_pct is not null), 0))::float8 as fat,
              (sum(qty_litre * snf_pct) / nullif(sum(qty_litre) filter (where snf_pct is not null), 0))::float8 as snf
         from vamaa_collection where day between $1::date and $2::date`, [from, to]),
    query<DayQty>(`select day::text, sum(qty_litre)::float8 as qty from vamaa_collection where day between $1::date and $2::date group by day`, [from, to]),
    // milk coming in from outside: not moved between tanks, put back by production, or a corrected balance
    query<DayQty & { collected: number }>(
      `select movement_date::text as day, sum(qty_litre)::float8 as qty, coalesce(sum(qty_litre) filter (where source = 'vamaa'), 0)::float8 as collected
         from tank_movement
        where scenario_id = $1 and movement_date between $2::date and $3::date and direction = 'in' and (source is null or source = 'vamaa')
        group by movement_date`, [sc, from, to]),
    query<{ litres: number }>(
      `select coalesce(sum(c.balance_litre), 0)::float8 as litres
         from tank t
         join lateral (select balance_litre from tank_movement m where m.tank_id = t.id and m.movement_date <= $2::date
                        order by m.movement_date desc, m.created_at desc limit 1) c on true
        where t.scenario_id = $1 and t.is_active`, [sc, to]),
    query<{ day: string; name: string; unit: string; milk: number; n: number; made: number; not_entered: number }>(
      `select b.batch_date::text as day, p.name, p.unit, coalesce(sum(b.milk_litre), 0)::float8 as milk, count(*)::int as n,
              coalesce(sum(b.output_qty), 0)::float8 as made,
              count(*) filter (where b.milk_litre > 0 and coalesce(b.output_qty, 0) <= 0)::int as not_entered
         from bulk_batch b join bulk_product p on p.id = b.bulk_product_id
        where b.scenario_id = $1 and b.batch_date between $2::date and $3::date
        group by b.batch_date, p.id order by p.sort_order, p.name`, [sc, from, to]),
    query<{ day: string; sku_id: string; pieces: number; bulk: number }>(
      `select d.day::text, d.sku_id, sum((d.cases * t.pcs_per_case + d.loose_pcs) * t.pieces)::float8 as pieces,
              sum((d.cases * t.pcs_per_case + d.loose_pcs) * t.pieces * coalesce(s.bulk_qty_per_pc, 0))::float8 as bulk
         from sku_pack_day d join sku_pack_type t on t.id = d.pack_type_id join sku s on s.id = d.sku_id
        where d.scenario_id = $1 and d.day between $2::date and $3::date and (d.cases > 0 or d.loose_pcs > 0)
        group by d.day, d.sku_id`, [sc, from, to]),
    // what left on trucks: trips confirmed as dispatched or already on the road, less the stops that came back
    query<{ code: string; name: string; qty: number }>(
      `select p.sku_code as code, p.sku_name as name, sum(i.quantity)::float8 as qty
         from dist_trip t join dist_trip_stop s on s.trip_id = t.id
         join fp_booking_order_item i on i.booking_order_uid = s.order_uid join fp_product p on p.uid = i.product_uid
        where ${OUT} and s.status <> 'not_delivered'
        group by p.uid, p.sku_code, p.sku_name having sum(i.quantity) > 0`, [from, to]),
    query<DayQty>(
      `select t.trip_date::text as day, count(*)::float8 as qty from dist_trip t join dist_trip_stop s on s.trip_id = t.id
        where ${OUT} and s.status <> 'not_delivered' group by t.trip_date`, [from, to]),
    query<{ orders: number; delivered: number }>(
      `select count(*) filter (where s.status <> 'not_delivered')::int as orders, count(*) filter (where s.status = 'delivered')::int as delivered
         from dist_trip t join dist_trip_stop s on s.trip_id = t.id where ${OUT}`, [from, to]),
    query<{ sku_id: string; code: string; name: string; type_code: string; sku_code: string; pieces: number; bulk: string | null; unit: string | null }>(
      `select s.id as sku_id, s.code, s.name, coalesce(t.master_sku_no::text, s.master_sku_no::text, s.code) as type_code,
              coalesce(s.master_sku_no::text, s.code) as sku_code, t.pieces::float8 as pieces, p.name as bulk, p.unit
         from sku s join sku_pack_type t on t.sku_id = s.id left join bulk_product p on p.id = s.bulk_product_id
        where s.scenario_id = $1 order by s.sort_order, s.name, t.sort_order`, [sc]),
    productLabels(),
  ]);

  // ---- product by product: the batches, then the SKUs packed from them and sent out
  const products = new Map<string, CycleProduct>();
  const product = (name: string | null, unit: string) => {
    const key = name ?? "";
    let p = products.get(key);
    if (!p) products.set(key, (p = { name, unit, milk: 0, batches: 0, made: 0, notEntered: 0, packed: 0, skus: [] }));
    return p;
  };
  for (const b of batches) {
    const p = product(b.name, b.unit);
    p.milk += b.milk; p.batches += b.n; p.made += b.made; p.notEntered += b.not_entered;
  }

  const bySku = new Map<string, (typeof types)[number]>();
  const byCode = new Map<number, (typeof types)[number]>();
  for (const t of types) {
    if (!bySku.has(t.sku_id)) bySku.set(t.sku_id, t);
    const no = skuNo(t.type_code);
    if (no !== null && !byCode.has(no)) byCode.set(no, t);
  }
  const skus = new Map<string, CycleSku>();
  const sku = (t: (typeof types)[number]) => {
    let s = skus.get(t.sku_id);
    if (!s) {
      skus.set(t.sku_id, (s = { code: t.sku_code, label: labelOf(labels, t.sku_code, t.name), packed: 0, dispatched: 0 }));
      product(t.bulk, t.unit ?? "").skus.push(s);
    }
    return s;
  };
  for (const r of packed) {
    const t = bySku.get(r.sku_id);
    if (!t) continue;
    sku(t).packed += r.pieces;
    product(t.bulk, t.unit ?? "").packed += r.bulk;
  }
  for (const r of sent) {
    const no = skuNo(r.code);
    const t = no === null ? undefined : byCode.get(no);
    if (t) sku(t).dispatched += r.qty * t.pieces;
    else product(null, "").skus.push({ code: r.code, label: labelOf(labels, r.code, r.name), packed: 0, dispatched: r.qty });
  }
  const list = [...products.values()].filter((p) => p.name !== null).sort((a, b) => b.milk - a.milk);
  const other = products.get("");

  // ---- day by day
  const days = new Map<string, CycleDay>();
  const day = (d: string) => {
    let x = days.get(d);
    if (!x) days.set(d, (x = { day: d, collected: 0, intoTanks: 0, used: 0, batches: 0, packed: 0, dispatched: 0 }));
    return x;
  };
  for (const r of milkDays) day(r.day).collected += r.qty;
  for (const r of tankDays) day(r.day).intoTanks += r.qty;
  for (const r of batches) { const x = day(r.day); x.used += r.milk; x.batches += r.n; }
  for (const r of packed) day(r.day).packed += r.pieces;
  for (const r of sentDays) day(r.day).dispatched += r.qty;

  const made = new Map<string, number>();
  for (const b of batches) made.set(b.unit, (made.get(b.unit) ?? 0) + b.made);
  const all = [...skus.values(), ...(other?.skus ?? []).filter((s) => ![...skus.values()].includes(s))];

  return {
    from, to, milk,
    tanks: { in: total(tankDays, (r) => r.qty), fromCollection: total(tankDays, (r) => r.collected), closing: closing.litres },
    production: { milk: total(batches, (b) => b.milk), batches: total(batches, (b) => b.n), made: [...made].map(([unit, qty]) => ({ unit, qty })) },
    packing: { pieces: total(all, (s) => s.packed), skus: all.filter((s) => s.packed > 0).length },
    dispatch: { ...orders, pieces: total(all, (s) => s.dispatched) },
    products: other ? [...list, other] : list,
    days: [...days.values()].sort((a, b) => b.day.localeCompare(a.day)),
  };
}

/** A trip of the period that has left (or was confirmed to leave) the plant; $1 and $2 are the dates. */
const OUT = `t.trip_date between $1::date and $2::date and t.status <> 'cancelled' and (t.dispatched_at is not null or t.status in ('on_the_way', 'completed'))`;

const total = <T,>(rows: T[], f: (r: T) => number) => rows.reduce((a, r) => a + f(r), 0);
