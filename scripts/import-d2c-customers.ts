/**
 * Brings the old delivery system's customer export (CSV) into the Gaia app's customers (shop_customer).
 *
 *   npx tsx --conditions=react-server scripts/import-d2c-customers.ts <file.csv>           dry run: counts, nothing written
 *   npx tsx --conditions=react-server scripts/import-d2c-customers.ts <file.csv> --apply   writes
 *
 * - One account per mobile number, with no PIN: the customer claims it in the app with "Create account" and the SMS
 *   code (src/lib/shop/customer.ts), then sees their name, address and wallet.
 * - Skipped: invalid mobile numbers and test entries (written to <file>.skipped.csv). Blocked customers come in blocked.
 * - A number that already has an app account keeps its name and PIN; only empty details are filled in.
 * - The wallet starts at the "Effective Wallet Balance" as one "opening" entry (src/lib/shop/wallet.ts); both old
 *   balances are kept in the legacy record. Running it again changes nothing that is already there.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { tx, one } from "@/lib/db";
import { walletPost } from "@/lib/shop/wallet";

const [file, flag] = process.argv.slice(2);
if (!file) {
  console.error("usage: scripts/import-d2c-customers.ts <file.csv> [--apply]");
  process.exit(1);
}
const APPLY = flag === "--apply";

/** A small CSV reader (quoted fields, commas and newlines inside quotes). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const [head, ...body] = parseCsv(readFileSync(file, "utf8").replace(/^﻿/, ""));
const recs = body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? "").trim()])) as Record<string, string>);

const mobile = (s: string) => s.replace(/\D/g, "").slice(-10);
const validMobile = (m: string) => /^[6-9]\d{9}$/.test(m) && new Set(m).size > 2;
const isTest = (name: string) => /\b(test|testing|dummy|demo)\b/i.test(name) || /^test/i.test(name);
const money = (s: string) => { const n = Number(String(s).replace(/[,₹\s]/g, "")); return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0; };
const nul = (s: string | undefined) => (s && s !== "N/A" && s !== "******" && s !== "Not Set" ? s : null);

function geo(s: string): { lat: number; lng: number } | null {
  const m = /^(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)$/.exec(s ?? "");
  if (!m) return null;
  const lat = Number(m[1]), lng = Number(m[2]);
  // Raipur and around: a pin far away (e.g. the old system's default) is not kept
  return lat > 20 && lat < 22.5 && lng > 80.5 && lng < 83 ? { lat, lng } : null;
}

/** What the old system knew that has no column of its own, kept as a record on the account. */
function legacyOf(r: Record<string, string>) {
  const pick: Array<[string, string]> = [
    ["Status there", "Sub. Status"], ["Blocked there", "Is Blocked"], ["Wallet balance (effective)", "Effective Wallet Balance"],
    ["Wallet balance (total)", "Wallet Balance"], ["Credit limit", "Credit Limit"], ["Payment type", "Payment Type"], ["Payment mode", "Payment Mode"],
    ["Customer type", "Customer Type"], ["Group", "Group"], ["Hub", "Hub"], ["Delivery boy", "Delivery Boy"], ["Time slot", "Time slot"],
    ["Delivery preference", "Delivery Preference"], ["Current consumption", "Current Consumption"], ["Total orders", "Total Orders"],
    ["Total revenue", "Total Revenue"], ["First delivery", "First Delivery Date"], ["Last delivery", "Last Delivery Date"],
    ["Due since", "Due Since"], ["Last payment", "Last Payment Before Days"], ["Customer since", "Created Date"], ["Created time", "Created Time"],
    ["Last app use", "Last Device Active"], ["Device", "Last Device Type"], ["CRM agent", "CRM Agent"], ["Source", "Source"],
    ["Sub-source", "Sub-source"], ["Location there", "Geo location"], ["DND", "DND"],
  ];
  const out: Record<string, string> = {};
  for (const [label, col] of pick) {
    const v = nul(r[col]);
    if (v !== null && v !== "" && !(label === "DND" && v === "No") && !(label === "Blocked there" && v === "Active")) out[label] = v;
  }
  return out;
}

type Plan = { r: Record<string, string>; phone: string; blocked: boolean; opening: number };
const plan: Plan[] = [];
const skipped: Array<{ id: string; name: string; mobile: string; why: string }> = [];
const seen = new Set<string>();
for (const r of recs) {
  const phone = mobile(r["Mobile"] ?? "");
  const name = r["Name"] ?? "";
  if (!validMobile(phone)) { skipped.push({ id: r["Id"], name, mobile: r["Mobile"], why: "invalid mobile number" }); continue; }
  if (isTest(name)) { skipped.push({ id: r["Id"], name, mobile: r["Mobile"], why: "test entry" }); continue; }
  if (seen.has(phone)) { skipped.push({ id: r["Id"], name, mobile: r["Mobile"], why: "same mobile twice in the file" }); continue; }
  seen.add(phone);
  plan.push({ r, phone, blocked: /blocked/i.test(r["Is Blocked"] ?? ""), opening: money(r["Effective Wallet Balance"]) });
}

(async () => {
  let created = 0, updated = 0, already = 0, wallets = 0, walletTotal = 0, blockedN = 0;
  const differ = plan.filter((p) => money(p.r["Wallet Balance"]) !== p.opening).map((p) => `${p.r["Id"]} ${p.r["Name"]}: effective ${p.opening}, total ${money(p.r["Wallet Balance"])}`);
  for (const p of plan) {
    const r = p.r;
    const g = geo(r["Geo location"]);
    const alt = mobile(r["Alternate Number"] ?? "");
    const fields = {
      name: (r["Name"] ?? "").replace(/\s+/g, " ").slice(0, 80),
      email: nul(r["Email Id"])?.toLowerCase() ?? null,
      address: nul(r["Address"]),
      area: nul(r["Area"]),
      society: nul(r["Sub Area"]),
      city: nul(r["City"]),
      alt_phone: validMobile(alt) && alt !== p.phone ? alt : null,
      lat: g?.lat ?? null,
      lng: g?.lng ?? null,
      legacy_id: r["Id"] || null,
      legacy: legacyOf(r),
    };
    const ex = await one<{ id: number; imported: boolean }>(`select id, imported_at is not null as imported from shop_customer where phone = $1`, [p.phone]);
    if (ex?.imported) { already++; continue; }
    if (p.blocked) blockedN++;
    if (p.opening !== 0) { wallets++; walletTotal += p.opening; }
    if (!APPLY) { if (ex) updated++; else created++; continue; }
    await tx(async (c) => {
      let id: number;
      if (ex) {
        // an app account already: keep its name, PIN and address; fill what is empty and keep the record
        await c.query(
          `update shop_customer set email = coalesce(email, $2), area = coalesce(area, $3), society = coalesce(society, $4), city = coalesce(city, $5),
                  alt_phone = coalesce(alt_phone, $6), address = coalesce(address, $7), lat = coalesce(lat, $8), lng = coalesce(lng, $9),
                  name = case when coalesce(trim(name), '') = '' then $10 else name end,
                  legacy_id = coalesce(legacy_id, $11), legacy = $12, imported_at = now(), blocked = blocked or $13
            where id = $1`,
          [ex.id, fields.email, fields.area, fields.society, fields.city, fields.alt_phone, fields.address, fields.lat, fields.lng, fields.name,
            fields.legacy_id, JSON.stringify(fields.legacy), p.blocked],
        );
        id = ex.id;
        updated++;
      } else {
        const ins = await c.query<{ id: number }>(
          `insert into shop_customer (name, phone, pin_hash, email, address, area, society, city, alt_phone, lat, lng, legacy_id, legacy, imported_at, blocked)
           values ($1, $2, null, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now(), $13) returning id`,
          [fields.name, p.phone, fields.email, fields.address, fields.area, fields.society, fields.city, fields.alt_phone, fields.lat, fields.lng,
            fields.legacy_id, JSON.stringify(fields.legacy), p.blocked],
        );
        id = ins.rows[0].id;
        created++;
      }
      const hasOpening = (await c.query(`select 1 from shop_wallet_txn where customer_id = $1 and kind = 'opening'`, [id])).rows[0];
      if (p.opening !== 0 && !hasOpening) {
        await walletPost(c, id, p.opening, "opening", { note: "Carried over from the old system", by: "Import" });
      }
    });
  }
  writeFileSync(`${file}.skipped.csv`, ["Id,Name,Mobile,Why", ...skipped.map((s) => [s.id, s.name, s.mobile, s.why].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","))].join("\n"));
  console.log(JSON.stringify({
    mode: APPLY ? "APPLIED" : "dry run (nothing written)",
    inFile: recs.length, skipped: skipped.length, skippedWhy: skipped.reduce((a, s) => ({ ...a, [s.why]: (a[s.why] ?? 0) + 1 }), {} as Record<string, number>),
    newAccounts: created, existingAccountsFilledIn: updated, alreadyImported: already, blocked: blockedN,
    walletsWithBalance: wallets, walletNet: Math.round(walletTotal * 100) / 100,
    effectiveDiffersFromTotal: differ.length,
  }, null, 2));
  if (differ.length) console.log("effective vs total wallet:\n  " + differ.join("\n  "));
  process.exit(0);
})().catch((e) => { console.error("ERR", e); process.exit(1); });
