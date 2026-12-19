/**
 * Restores the daily bulk-production master (bulk_product + bulk_product_ingredient)
 * on the active scenario, and links the SKUs to the products they are packed from.
 *
 * The rebuild left bulk_product empty, so /daily/products and the daily Production
 * table had nothing and SKUs had bulk_product_id = null. This recreates the products
 * from the recipe sheet (ingredient cost_objects already seeded by seed-sweet-products),
 * then re-runs db/015's seed `values` as an UPDATE to set sku.bulk_product_id +
 * bulk_qty_per_pc. Idempotent: on conflict do nothing / where ... is null.
 *
 *   node_modules/.bin/tsx db/restore-bulk-products.ts
 */
import "dotenv/config";
import fs from "node:fs";
import { pool } from "../src/lib/db";

// ingredient master units (from seed-sweet-products INGREDIENTS)
const ING_UNIT: Record<string, string> = {
  milk: "L", dahi: "L", water: "L", paneer: "kg", sugar: "kg",
  lychee_flavour: "ml", raspberry_red_colour: "g", muskmelon_flavour: "ml", lemon_yellow_colour: "g",
  rose_flavour: "ml", mango_pulp: "kg", strawberry_pulp: "kg", jeera: "kg", white_salt: "kg",
  black_salt: "kg", kali_mirch: "kg", pista: "kg", badam: "kg", elaichi: "kg", kesari_colour: "g",
  cardamom_flavour: "ml", bangali_booster: "g", saffron_flavour: "ml", culture: "U", lactovit: "g",
  colour: "g", flavour: "ml",
};

interface Prod { code: string; name: string; unit: "kg" | "L"; ings: string[] }
const PRODUCTS: Prod[] = [
  { code: "toned_milk", name: "Toned Milk", unit: "L", ings: ["milk", "lactovit"] },
  { code: "cow_milk", name: "Cow Milk", unit: "L", ings: ["milk", "lactovit"] },
  { code: "sweet_milk", name: "Sweet Milk", unit: "L", ings: ["milk", "sugar", "lemon_yellow_colour", "flavour"] },
  { code: "plain_dahi_14_5", name: "Plain Dahi (14.5)", unit: "kg", ings: ["milk", "culture", "lactovit"] },
  { code: "plain_dahi_13_0", name: "Plain Dahi (13.0)", unit: "kg", ings: ["milk", "culture", "lactovit"] },
  { code: "kadhi_dahi", name: "Kadhi Dahi", unit: "kg", ings: ["milk", "culture", "lactovit"] },
  { code: "sweet_dahi_lychee", name: "Sweet Dahi - Lychee", unit: "kg", ings: ["milk", "sugar", "lychee_flavour", "raspberry_red_colour"] },
  { code: "sweet_dahi_muskmelon", name: "Sweet Dahi - Muskmelon", unit: "kg", ings: ["milk", "sugar", "muskmelon_flavour", "lemon_yellow_colour"] },
  { code: "misti_doi", name: "Misti Doi", unit: "kg", ings: ["milk", "sugar", "colour", "flavour"] },
  { code: "sweet_lassi", name: "Sweet Lassi", unit: "L", ings: ["dahi", "sugar", "rose_flavour", "water"] },
  { code: "sweet_lassi_mango", name: "Sweet Lassi - Mango", unit: "L", ings: ["dahi", "sugar", "water", "mango_pulp"] },
  { code: "sweet_lassi_strawberry", name: "Sweet Lassi - Strawberry", unit: "L", ings: ["dahi", "sugar", "water", "strawberry_pulp"] },
  { code: "masala_chaach", name: "Masala Chaach", unit: "L", ings: ["dahi", "jeera", "white_salt", "black_salt", "kali_mirch", "water"] },
  { code: "rabadi", name: "Rabadi", unit: "kg", ings: ["milk", "sugar", "paneer", "pista", "badam", "elaichi", "kesari_colour"] },
  { code: "peda", name: "Peda", unit: "kg", ings: ["milk", "sugar", "cardamom_flavour", "bangali_booster"] },
  { code: "kesar_peda", name: "Kesar Peda", unit: "kg", ings: ["milk", "sugar", "cardamom_flavour", "bangali_booster", "kesari_colour", "saffron_flavour"] },
  { code: "khowa", name: "Khowa", unit: "kg", ings: ["milk"] },
  { code: "shrikhand", name: "ShriKhand", unit: "kg", ings: ["milk", "sugar", "colour", "flavour"] },
  { code: "paneer", name: "Paneer", unit: "kg", ings: ["milk"] },
  { code: "desi_ghee", name: "Desi Ghee", unit: "kg", ings: ["milk"] },
  { code: "cow_ghee", name: "Cow Ghee", unit: "kg", ings: ["milk"] },
];

(async () => {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local app.actor = 'restore-bulk-products'");
    const sid = (await c.query<{ id: string }>(`select id from scenario order by (status='active') desc, created_at desc limit 1`)).rows[0].id;

    // ingredient code -> cost_object id (class 'ingredient')
    const ing = new Map<string, string>();
    for (const r of (await c.query<{ code: string; id: string }>(
      `select o.code, o.id from cost_object o join object_class k on k.id = o.class_id and k.code = 'ingredient' where o.scenario_id = $1`, [sid])).rows) {
      ing.set(r.code, r.id);
    }

    for (const [i, p] of PRODUCTS.entries()) {
      const row = await c.query<{ id: string }>(
        `insert into bulk_product (scenario_id, code, name, unit, is_active, sort_order)
         values ($1,$2,$3,$4,true,$5)
         on conflict (scenario_id, code) do nothing
         returning id`, [sid, p.code, p.name, p.unit, i]);
      const id = row.rows[0]?.id
        ?? (await c.query<{ id: string }>(`select id from bulk_product where scenario_id = $1 and code = $2`, [sid, p.code])).rows[0].id;
      for (const [j, code] of p.ings.entries()) {
        const iid = ing.get(code);
        if (!iid) { console.warn(`  ! ingredient ${code} missing (skipped on ${p.code})`); continue; }
        await c.query(
          `insert into bulk_product_ingredient (bulk_product_id, ingredient_id, unit, sort_order)
           values ($1,$2,$3,$4) on conflict (bulk_product_id, ingredient_id) do nothing`,
          [id, iid, ING_UNIT[code] ?? "kg", j]);
      }
    }

    // link SKUs using db/015's own seed values
    const s015 = fs.readFileSync("db/015_sku_packing.sql", "utf8");
    const start = s015.indexOf("with seed (ord");
    const insertIdx = s015.indexOf("insert into sku", start);
    if (start < 0 || insertIdx < 0) throw new Error("could not slice db/015 seed CTE");
    const cte = s015.slice(start, insertIdx); // the `with seed (...) as (values ...)` block
    const linked = await c.query(
      cte +
      `update sku s set bulk_product_id = bp.id,
              bulk_qty_per_pc = coalesce(s.bulk_qty_per_pc, seed.per_pc)
         from seed join bulk_product bp on bp.code = seed.bulk
        where s.code = seed.code and bp.scenario_id = s.scenario_id and s.scenario_id = $1
          and s.bulk_product_id is null and seed.bulk is not null`,
      [sid]);

    await c.query("commit");
    const bp = await c.query<{ n: string }>(`select count(*) n from bulk_product where scenario_id = $1`, [sid]);
    const bpi = await c.query<{ n: string }>(`select count(*) n from bulk_product_ingredient i join bulk_product p on p.id = i.bulk_product_id where p.scenario_id = $1`, [sid]);
    const sk = await c.query<{ n: string }>(`select count(*) n from sku where scenario_id = $1 and bulk_product_id is not null`, [sid]);
    console.log(`bulk_product: ${bp.rows[0].n}, bulk_product_ingredient: ${bpi.rows[0].n}, SKUs linked: ${sk.rows[0].n} (updated now: ${linked.rowCount})`);
  } catch (e) {
    await c.query("rollback");
    console.error("ROLLBACK:", e instanceof Error ? e.message : e);
    process.exit(1);
  } finally {
    c.release();
  }
  await pool.end();
})().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
