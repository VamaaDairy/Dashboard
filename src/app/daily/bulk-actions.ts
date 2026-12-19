"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { query, tx } from "@/lib/db";
import { userFromToken } from "@/lib/access-server";
import { activeScenarioId } from "@/lib/model/load";
import { recomputeTank, syncBatchMilk } from "@/lib/tanks/engine";
import { syncMilkProcessed } from "@/lib/production/sync";
import type { Result } from "@/app/tanks/actions";

const text = (form: FormData, key: string) => String(form.get(key) ?? "").trim();

function slug(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

async function guard(fn: () => Promise<void>): Promise<Result> {
  try {
    await fn();
    revalidatePath("/daily", "layout");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Add or rename a product made in bulk. Its unit (kg or L) is fixed once batches exist. */
export async function saveBulkProduct(form: FormData): Promise<Result> {
  return guard(async () => {
    const id = text(form, "id");
    const name = text(form, "name");
    if (!name) throw new Error("Give the product a name");
    const unit = text(form, "unit") === "L" ? "L" : "kg";
    const isActive = form.get("is_active") !== null;
    const scenario = await activeScenarioId();

    if (id) {
      const used = await query(`select 1 from bulk_batch where bulk_product_id = $1 limit 1`, [id]);
      const current = await query<{ unit: string }>(`select unit from bulk_product where id = $1`, [id]);
      if (used.length && current[0]?.unit !== unit) {
        throw new Error("This product already has batches, so its unit can't change");
      }
      await query(
        `update bulk_product set name = $2, unit = $3, is_active = $4 where id = $1`,
        [id, name, unit, isActive],
      );
      return;
    }

    const code = slug(name);
    if (!/^[a-z][a-z0-9_]*$/.test(code)) throw new Error("Use a name that starts with a letter");
    const taken = await query(`select 1 from bulk_product where scenario_id = $1 and code = $2`, [scenario, code]);
    if (taken.length) throw new Error(`"${name}" is already on the list`);
    await query(
      `insert into bulk_product (scenario_id, code, name, unit, is_active, sort_order)
       values ($1, $2, $3, $4, $5, (select coalesce(max(sort_order), 0) + 1 from bulk_product where scenario_id = $1))`,
      [scenario, code, name, unit, isActive],
    );
  });
}

/**
 * Sets a product's standing ingredient list: which ingredients it is made
 * with, in this order, and the unit each is entered in. Quantities stay on
 * the day. Removing one here doesn't touch days already saved.
 */
export async function saveProductIngredients(
  productId: string, lines: { ingredient_id: string; unit: string; qty?: number | null; qty_formula?: string | null }[],
): Promise<Result> {
  try {
    const scenario = await activeScenarioId();
    const product = await query(`select 1 from bulk_product where id = $1 and scenario_id = $2`, [productId, scenario]);
    if (!product.length) throw new Error("That product no longer exists - reload the page");
    await tx(async (client) => {
      await client.query(`delete from bulk_product_ingredient where bulk_product_id = $1`, [productId]);
      const seen = new Set<string>();
      for (const [i, l] of lines.entries()) {
        if (!l.ingredient_id || seen.has(l.ingredient_id)) continue;
        seen.add(l.ingredient_id);
        const formula = String(l.qty_formula ?? "").trim() || null;
        const qty = formula ? null : (l.qty === null || l.qty === undefined || !Number.isFinite(Number(l.qty)) ? null : Number(l.qty));
        if (qty !== null && qty < 0) throw new Error("Quantity can't be negative");
        await client.query(
          `insert into bulk_product_ingredient (bulk_product_id, ingredient_id, unit, qty, qty_formula, sort_order)
           select $1, o.id, $3, $4, $5, $6 from cost_object o where o.id = $2 and o.scenario_id = $7`,
          [productId, l.ingredient_id, l.unit || "kg", qty, formula, i, scenario],
        );
      }
    });
    revalidatePath("/daily", "layout");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** One product's line in the day's table, as the page sends it. */
export interface DayRow {
  bulk_product_id: string;
  output_qty: number | null;
  /** milk taken out of the tanks for it: which tank, how many litres, and optionally its lab test */
  milk: { tank_id: string; litres: number; fat_pct?: number | null; snf_pct?: number | null; clr?: number | null }[];
  /** milk not used, put back into a tank at the blend it was drawn at */
  returns: { tank_id: string; litres: number }[];
  /** toned / cow milk only: put the output (yield) back into this tank */
  output_tank_id?: string | null;
  labour_workers: number | null;
  labour_hours: number | null;
  labour_cost: number | null;
  notes: string | null;
  ingredients: { ingredient_id: string | null; name: string; qty: number; unit: string }[];
}

/** Products whose output is milk again and can go back into a tank. */
const TANK_OUTPUT = new Set(["toned_milk", "cow_milk"]);

function check(v: number | null, label: string) {
  if (v === null) return;
  if (!Number.isFinite(v) || v < 0) throw new Error(`${label}: "${v}" is not a valid number`);
}

/** An optional lab reading: blank is fine, otherwise a number from 0 to [max]. */
function reading(v: number | null | undefined, max: number, label: string): number | null {
  if (v === null || v === undefined) return null;
  if (!Number.isFinite(v) || v < 0 || v > max) throw new Error(`${label}: ${v} doesn't look right (0 to ${max})`);
  return v;
}

/**
 * Saves the whole day's table at once. A product left at zero everywhere,
 * with no milk and no ingredients, wasn't made that day and has no row;
 * anything else is stored, with its ingredient lines replacing whatever it had.
 *
 * Milk is taken out of the tanks: each product's draws replace the ones it
 * had, as 'out' movements on the batch date, and every tank touched is
 * replayed - so a draw a tank can't cover rolls the whole save back. The
 * fat, SNF and ₹/L come from each tank's blend, never from the page.
 * The output of toned and cow milk can be put into a tank as milk, at the
 * draws' blend (fat and SNF can be corrected on the tank afterwards).
 * Milk not used can be returned: an 'in' on the tank of the user's choice
 * at the draws' weighted blend, and the batch's milk is the net of the two.
 */
export async function saveProductionDay(date: string, rows: DayRow[]): Promise<Result> {
  return guard(async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Pick a date");
    const scenario = await activeScenarioId();
    const me = await userFromToken((await cookies()).get("session")?.value);
    const who = me ? me.name || me.email : null;

    await tx(async (client) => {
      const touched = new Set<string>();   // tanks whose ledger changed
      const batchIds: string[] = [];

      for (const r of rows) {
        const products = await client.query<{ name: string; code: string }>(
          `select name, code from bulk_product where id = $1 and scenario_id = $2`, [r.bulk_product_id, scenario]);
        const name = products.rows[0]?.name;
        const code = products.rows[0]?.code;
        if (!name) throw new Error("A product in the table no longer exists - reload the page");

        check(r.output_qty, `${name}: output`);
        check(r.labour_workers, `${name}: workers`);
        check(r.labour_hours, `${name}: hours`);
        check(r.labour_cost, `${name}: labour ₹`);
        // a 0 is a real entry (not used today); a blank is not
        const lines = (r.ingredients ?? []).filter((l) => l.name && String(l.qty ?? "").trim() !== "" && Number(l.qty) >= 0);
        for (const l of lines) check(Number(l.qty), `${name}: ${l.name}`);

        // one draw per tank: two lines on the same tank are added together
        const draws = new Map<string, number>();
        // the lab test of each tank's milk, if entered (a separate record; the tank's own blend is untouched)
        const tests = new Map<string, { fat: number | null; snf: number | null; clr: number | null }>();
        for (const m of r.milk ?? []) {
          check(m.litres, `${name}: milk`);
          if (!m.tank_id || !(m.litres > 0)) continue;
          draws.set(m.tank_id, (draws.get(m.tank_id) ?? 0) + m.litres);
          const t = {
            fat: reading(m.fat_pct, 20, `${name}: lab FAT %`),
            snf: reading(m.snf_pct, 20, `${name}: lab SNF %`),
            clr: reading(m.clr, 40, `${name}: lab CLR`),
          };
          if (t.fat !== null || t.snf !== null || t.clr !== null) tests.set(m.tank_id, t);
        }
        if (draws.size) {
          const tanks = await client.query(`select id from tank where id = any($1) and scenario_id = $2`, [[...draws.keys()], scenario]);
          if (tanks.rowCount !== draws.size) throw new Error(`${name}: a tank picked no longer exists - reload the page`);
        }

        // milk put back: one return per tank, never more than the batch drew
        const returns = new Map<string, number>();
        for (const m of r.returns ?? []) {
          check(m.litres, `${name}: returned milk`);
          if (!m.tank_id || !(m.litres > 0)) continue;
          returns.set(m.tank_id, (returns.get(m.tank_id) ?? 0) + m.litres);
        }
        if (returns.size) {
          const drawn = [...draws.values()].reduce((s, l) => s + l, 0);
          const back = [...returns.values()].reduce((s, l) => s + l, 0);
          if (back > drawn + 0.005) {
            throw new Error(`${name}: ${back} L returned is more than the ${drawn} L taken from the tanks`);
          }
          const tanks = await client.query(`select id from tank where id = any($1) and scenario_id = $2`, [[...returns.keys()], scenario]);
          if (tanks.rowCount !== returns.size) throw new Error(`${name}: a tank picked for the returned milk no longer exists - reload the page`);
        }

        // toned / cow milk: the yield goes back into a tank as milk
        const outputs = new Map<string, number>();
        if (r.output_tank_id) {
          if (!TANK_OUTPUT.has(code)) throw new Error(`${name}: only toned and cow milk can be put back into a tank`);
          if (!(Number(r.output_qty) > 0)) throw new Error(`${name}: enter the yield to put it back into a tank`);
          const t = await client.query(`select 1 from tank where id = $1 and scenario_id = $2`, [r.output_tank_id, scenario]);
          if (!t.rowCount) throw new Error(`${name}: the tank picked for the output no longer exists - reload the page`);
          outputs.set(r.output_tank_id, Number(r.output_qty));
        }

        // what this product drew and returned before; if the milk is unchanged
        // (e.g. only the yield was edited) the tank ledger is left alone, so a
        // back-dated edit can never fail on tank balances.
        const before = await client.query<{ tank_id: string; kind: string; litres: string }>(
          `select m.tank_id,
                  case when m.direction = 'out' then 'out' when m.source = 'production_output' then 'output' else 'return' end as kind,
                  sum(m.qty_litre) as litres
             from tank_movement m join bulk_batch b on b.id = m.bulk_batch_id
            where b.scenario_id = $1 and b.batch_date = $2 and b.bulk_product_id = $3
            group by m.tank_id, kind`,
          [scenario, date, r.bulk_product_id],
        );
        const sameMap = (rowsFor: string, want: Map<string, number>) => {
          const have = before.rows.filter((x) => x.kind === rowsFor);
          return have.length === want.size
            && have.every((x) => Math.abs(Number(x.litres) - (want.get(x.tank_id) ?? -1)) < 0.0005);
        };
        const milkUnchanged = sameMap("out", draws) && sameMap("return", returns) && sameMap("output", outputs);
        if (!milkUnchanged) before.rows.forEach((t) => touched.add(t.tank_id));

        const empty = [r.output_qty, r.labour_workers, r.labour_hours, r.labour_cost].every((v) => !v)
          && lines.length === 0 && draws.size === 0;
        if (empty) {
          // its draws and returns go with it (on delete cascade)
          await client.query(
            `delete from bulk_batch where scenario_id = $1 and batch_date = $2 and bulk_product_id = $3`,
            [scenario, date, r.bulk_product_id],
          );
          continue;
        }

        const saved = await client.query<{ id: string }>(
          `insert into bulk_batch (scenario_id, batch_date, bulk_product_id, output_qty,
                                   labour_workers, labour_hours, labour_cost, notes)
           values ($1, $2, $3, $4, $5, $6, $7, $8)
           on conflict (scenario_id, batch_date, bulk_product_id) do update set
             output_qty = excluded.output_qty,
             labour_workers = excluded.labour_workers, labour_hours = excluded.labour_hours,
             labour_cost = excluded.labour_cost, notes = excluded.notes
           returning id`,
          [scenario, date, r.bulk_product_id, r.output_qty, r.labour_workers, r.labour_hours, r.labour_cost, r.notes],
        );
        const batchId = saved.rows[0].id;
        batchIds.push(batchId);

        await client.query(`delete from bulk_batch_ingredient where batch_id = $1`, [batchId]);
        for (const [i, l] of lines.entries()) {
          await client.query(
            `insert into bulk_batch_ingredient (batch_id, ingredient_id, name, qty, unit, sort_order)
             values ($1, $2, $3, $4, $5, $6)`,
            [batchId, l.ingredient_id || null, l.name, Number(l.qty), l.unit || "kg", i],
          );
        }

        // lab tests: one per tank drawn from; a tank no longer drawn from, or left blank, loses its test
        await client.query(`delete from production_milk_test where batch_id = $1 and not (tank_id = any($2::uuid[]))`, [batchId, [...tests.keys()]]);
        for (const [tankId, t] of tests) {
          await client.query(
            `insert into production_milk_test (batch_id, tank_id, fat_pct, snf_pct, clr, entered_by)
             values ($1, $2, $3, $4, $5, $6)
             on conflict (batch_id, tank_id) do update set fat_pct = excluded.fat_pct, snf_pct = excluded.snf_pct, clr = excluded.clr,
               entered_by = case when (production_milk_test.fat_pct, production_milk_test.snf_pct, production_milk_test.clr)
                                      is not distinct from (excluded.fat_pct, excluded.snf_pct, excluded.clr)
                                 then production_milk_test.entered_by else excluded.entered_by end,
               updated_at = case when (production_milk_test.fat_pct, production_milk_test.snf_pct, production_milk_test.clr)
                                      is not distinct from (excluded.fat_pct, excluded.snf_pct, excluded.clr)
                                 then production_milk_test.updated_at else now() end`,
            [batchId, tankId, t.fat, t.snf, t.clr, who],
          );
        }

        if (milkUnchanged) continue;

        const old = await client.query<{ created_at: Date | null }>(
          `delete from tank_movement where bulk_batch_id = $1 returning (case when direction = 'out' then created_at end) as created_at`, [batchId]);
        // draws saved again keep their place in the day's order, so they don't move after milk that came in later
        const placed = old.rows.map((r) => r.created_at).filter((d): d is Date => d !== null).sort((x, y) => +x - +y)[0] ?? null;
        for (const [tankId, litres] of draws) {
          await client.query(
            `insert into tank_movement (scenario_id, tank_id, movement_date, direction, qty_litre, notes, source, bulk_batch_id, created_at)
             values ($1, $2, $3, 'out', $4, $5, 'production', $6, coalesce($7, now()))`,
            [scenario, tankId, date, litres, `Production · ${name}`, batchId, placed],
          );
          touched.add(tankId);
        }

        // clock_timestamp so the return replays after the draws; the engine sets its blend
        for (const [tankId, litres] of returns) {
          await client.query(
            `insert into tank_movement (scenario_id, tank_id, movement_date, direction, qty_litre, notes, source, bulk_batch_id, created_at)
             values ($1, $2, $3, 'in', $4, $5, 'production_return', $6, clock_timestamp())`,
            [scenario, tankId, date, litres, `Returned from production · ${name}`, batchId],
          );
          touched.add(tankId);
        }

        // the output goes in after the draws; the engine sets it to the draws' blend
        for (const [tankId, litres] of outputs) {
          await client.query(
            `insert into tank_movement (scenario_id, tank_id, movement_date, direction, qty_litre, notes, source, bulk_batch_id, created_at)
             values ($1, $2, $3, 'in', $4, $5, 'production_output', $6, clock_timestamp())`,
            [scenario, tankId, date, litres, `${name} made · put back`, batchId],
          );
          touched.add(tankId);
        }
      }

      for (const tankId of touched) await recomputeTank(client, tankId);
      await syncBatchMilk(client, batchIds);
    });
    await syncMilkProcessed(scenario, [date]);
    revalidatePath("/tanks", "layout");
  });
}
