"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { ProductCell } from "@/components/products/Product";
import { useRouter } from "next/navigation";
import { Copy, Package, Plus, Search, Settings2, Trash2 } from "lucide-react";
import { saveSkuLink, savePackType, saveSkuDay, saveSkuPacking, type MaterialLine } from "@/app/daily/sku-actions";
import { BASIS_LABEL, qtyFromBasis, rateMaterial, standardMaterial, type Basis } from "@/lib/production/packing";
import { batchNo } from "@/lib/production/batch-code";
import { Empty, Section, THead, Th } from "@/components/tanks/ui";
import { DateBar } from "@/components/tanks/TankDayBoard";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatNumber } from "@/lib/format";
import type { BulkProduct } from "@/lib/production/data";
import type { BatchChoice, BulkYield, PackMaterial, PackagingOption, PackingListLine, PackTemplate, SkuDayRow, SkuHistoryDay } from "@/lib/production/sku";

/** cases and loose pieces as typed, and the batch picked (a bulk_batch id, or "" for none yet) */
type Entry = { cases: string; loose_pcs: string; batch: string };
type MLine = MaterialLine & { custom?: boolean };
const toLine = (m: PackMaterial): MLine => ({ packaging_id: m.packaging_id, name: m.name, qty: String(Number(m.qty)), unit: m.unit, price: String(Number(m.price)) });
const lineAmount = (l: MLine) => val(l.qty) * val(l.price);
const materialCost = (ls: MLine[]) => ls.reduce((t, l) => t + lineAmount(l), 0);

const val = (s: string) => {
  const v = Number(s.replace(/,/g, "").trim());
  return s.trim() === "" || !Number.isFinite(v) ? 0 : v;
};
const cell = "w-20 rounded-md border border-border bg-white px-1.5 py-1 text-right text-[13px] focus:border-foreground/40 focus:outline-none disabled:bg-muted/50 disabled:text-tertiary-foreground";
const dayMonth = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short" });

export function SkuPackingDay({
  date, today, skus, bulkProducts, yields, history, materials, lastMaterials, packaging, packingLists, templates, batches,
}: {
  /** the batches of the 14 days up to this day - one list; each SKU is offered its own bulk product's */
  batches: BatchChoice[];
  templates: PackTemplate[];
  packingLists: Record<string, PackingListLine[]>;
  date: string;
  today: string;
  skus: SkuDayRow[];
  bulkProducts: BulkProduct[];
  yields: BulkYield[];
  history: SkuHistoryDay[];
  materials: Record<string, PackMaterial[]>;
  lastMaterials: Record<string, { day: string; lines: PackMaterial[] }>;
  packaging: PackagingOption[];
}) {
  const router = useRouter();
  const [entries, setEntries] = useState<Record<string, Entry>>(() =>
    Object.fromEntries(skus.map((s) => [s.pack_type_id, { cases: String(Number(s.cases)), loose_pcs: String(Number(s.loose_pcs)), batch: s.bulk_batch_id ?? "" }])));
  const [mats, setMats] = useState<Record<string, MLine[]>>(() =>
    Object.fromEntries(skus.map((s) => [s.pack_type_id, (materials[s.pack_type_id] ?? []).map(toLine)])));
  const [packing, setPacking] = useState<SkuDayRow | null>(null);   // SKU whose packing material is open
  const [filter, setFilter] = useState("");
  const [category, setCategory] = useState<string>("All");
  const [setup, setSetup] = useState<SkuDayRow | null>(null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const set = (id: string, patch: Partial<Entry>) => {
    setEntries((e) => ({ ...e, [id]: { ...e[id], ...patch } }));
    setDirty(true);
    setSavedAt(null);
  };

  // packed units in this pack-type's own terms (cases of it + loose) - what the material is worked out from
  const unitsOf = (s: SkuDayRow) => val(entries[s.pack_type_id].cases) * s.pcs_per_case + val(entries[s.pack_type_id].loose_pcs);
  // base pieces - a box of 6 counts as 6; this is what stock and sales add up
  const pcsOf = (s: SkuDayRow) => unitsOf(s) * s.pieces;
  // a pack-type with a packing rate per piece costs pieces x rate; otherwise its standing packing list
  const stdLines = (s: SkuDayRow): MLine[] =>
    (s.pack_rate_per_pc !== null
      ? rateMaterial(Number(s.pack_rate_per_pc), unitsOf(s))
      : standardMaterial(packingLists[s.pack_type_id] ?? [], unitsOf(s), val(entries[s.pack_type_id].cases)))
      .map((m) => ({ packaging_id: m.packaging_id, name: m.name, qty: String(m.qty), unit: m.unit, price: String(m.price) }));
  // what the day's material will be: what was entered, else the standing list (Save day fills it in the same way)
  const effective = (s: SkuDayRow) => (mats[s.pack_type_id].length ? mats[s.pack_type_id] : unitsOf(s) > 0 ? stdLines(s) : []);
  const bulkOf = (s: SkuDayRow) => (s.bulk_qty_per_pc === null ? null : pcsOf(s) * Number(s.bulk_qty_per_pc));
  const productById = useMemo(() => new Map(bulkProducts.map((p) => [p.id, p])), [bulkProducts]);
  // the batches a SKU can be packed from: its bulk product's (all of them when it isn't linked to one); none for a SKU
  // made outside (UHT), whose batches are entered separately
  const batchesFor = (s: SkuDayRow) =>
    (s.made_outside ? [] : s.bulk_product_id ? batches.filter((b) => b.bulk_product_id === s.bulk_product_id) : batches);
  const batchLabel = (b: BatchChoice, withProduct: boolean) =>
    `${withProduct ? `${b.product} · ` : ""}${dayMonth(b.batch_date)}${b.batch_date === today ? " (today)" : b.batch_date === date ? " (same day)" : ""}${b.batch_no ? ` · #${b.batch_no}` : ""}${b.output_qty ? ` · ${formatNumber(b.output_qty, 1)} ${b.unit}` : ""}`;
  // packed, with batches to pick from, but none picked yet
  const needsBatch = (s: SkuDayRow) => pcsOf(s) > 0 && !entries[s.pack_type_id].batch && batchesFor(s).length > 0;
  const categories = useMemo(() => ["All", ...new Set(skus.map((s) => s.category))], [skus]);

  const shown = skus.filter((s) =>
    (category === "All" || s.category === category)
    && (!filter.trim() || `${s.code} ${s.name} ${s.pack_type_name}`.toLowerCase().includes(filter.trim().toLowerCase())));
  const groups = categories.slice(1)
    .map((c) => ({ category: c, rows: shown.filter((s) => s.category === c) }))
    .filter((g) => g.rows.length);

  const totals = useMemo(() => {
    const packed = skus.filter((s) => pcsOf(s) > 0);
    return {
      packed: new Set(packed.map((s) => s.sku_id)).size,
      pcs: packed.reduce((t, s) => t + pcsOf(s), 0),
      // product packed - kg and litres, never pieces added across SKUs
      kg: packed.filter((s) => productById.get(s.bulk_product_id ?? "")?.unit === "kg").reduce((t, s) => t + (bulkOf(s) ?? 0), 0),
      litres: packed.filter((s) => productById.get(s.bulk_product_id ?? "")?.unit === "L").reduce((t, s) => t + (bulkOf(s) ?? 0), 0),
      material: skus.reduce((t, s) => t + materialCost(effective(s)), 0),
      noMaterial: packed.filter((s) => effective(s).length === 0).length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, mats, skus]);

  // packed against yield, per batch: what the SKUs took out of it (in the bulk unit) vs what it gave, less what other
  // days already packed from it; today's batches show even before anything is packed from them
  const reconcile = useMemo(() => {
    type Line = { key: string; name: string; when: string | null; unit: "kg" | "L"; yieldQty: number | null; batch: boolean; before: number; packed: number; skus: Set<string> };
    const lines = new Map<string, Line>();
    let unlinked = 0;
    let outside = 0;
    for (const b of batches) {
      if (b.batch_date === date) lines.set(b.id, { key: b.id, name: b.product, when: b.batch_date, unit: b.unit, yieldQty: b.output_qty, batch: true, before: b.packed_elsewhere, packed: 0, skus: new Set() });
    }
    for (const s of skus) {
      if (pcsOf(s) <= 0) continue;
      // made outside: none of it came out of our batches
      if (s.made_outside) { outside += 1; continue; }
      const q = bulkOf(s);
      if (!s.bulk_product_id || q === null) { unlinked += 1; continue; }
      const chosen = batches.find((b) => b.id === entries[s.pack_type_id].batch);
      const key = chosen ? chosen.id : `product:${s.bulk_product_id}`;
      let l = lines.get(key);
      if (!l) {
        const p = productById.get(s.bulk_product_id);
        l = chosen
          ? { key, name: chosen.product, when: chosen.batch_date, unit: chosen.unit, yieldQty: chosen.output_qty, batch: true, before: chosen.packed_elsewhere, packed: 0, skus: new Set() }
          : { key, name: p?.name ?? "Bulk product", when: null, unit: p?.unit ?? "kg", yieldQty: null, batch: false, before: 0, packed: 0, skus: new Set() };
        lines.set(key, l);
      }
      l.packed += q;
      l.skus.add(s.sku_id);
    }
    return { lines: [...lines.values()], unlinked, outside };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, skus, batches, date, bulkProducts]);

  function save() {
    // every packed SKU names the batch it came from
    const missing = skus.filter(needsBatch);
    if (missing.length) {
      setError(`Choose the batch for ${missing.slice(0, 3).map((s) => s.name).join(", ")}${missing.length > 3 ? ` and ${missing.length - 3} more` : ""}`);
      return;
    }
    start(async () => {
      const res = await saveSkuDay(date, skus.map((s) => ({
        pack_type_id: s.pack_type_id, cases: entries[s.pack_type_id].cases, loose_pcs: entries[s.pack_type_id].loose_pcs, bulk_batch_id: entries[s.pack_type_id].batch || null,
        materials: mats[s.pack_type_id].map(({ packaging_id, name, qty, unit, price }) => ({ packaging_id, name, qty, unit, price })),
      })));
      if (!res.ok) { setError(res.error); return; }
      setError(null);
      setDirty(false);
      setSavedAt(new Date().toLocaleTimeString("en-IN"));
      router.refresh();
    });
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <DateBar date={date} today={today} basePath="/daily/sku" />
        <div className="flex items-center gap-3">
          <span className="text-[12px] text-muted-foreground">
            {error ? <span className="font-semibold text-destructive">{error}</span>
              : savedAt ? `Saved at ${savedAt}` : dirty ? "Unsaved changes" : skus.some((s) => s.saved) ? "Saved" : "Nothing packed for this day yet"}
          </span>
          <Button onClick={save} disabled={pending || !dirty} className="bg-foreground text-background hover:bg-foreground/85">
            {pending ? "Saving…" : "Save day"}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { label: "SKUs packed", value: `${totals.packed}`, unit: `of ${new Set(skus.map((s) => s.sku_id)).size}` },
          { label: "Product packed", value: formatNumber(totals.kg, 0), unit: `kg + ${formatNumber(totals.litres, 0)} L` },
          { label: "Packing material", value: `₹${formatNumber(totals.material, 0)}`, unit: totals.noMaterial ? `${totals.noMaterial} SKU${totals.noMaterial > 1 ? "s" : ""} without` : "" },
          { label: "Bulk batches today", value: `${yields.length}`, unit: yields.length ? `${yields.filter((y) => y.output_qty !== null && Number(y.output_qty) > 0).length} with yield` : "" },
        ].map((s) => (
          <div key={s.label} className="rounded-lg border border-border bg-card px-4 py-3 shadow-xs">
            <div className="text-[11px] font-medium text-muted-foreground">{s.label}</div>
            <div className="mt-1 flex items-baseline gap-1">
              <span className="text-[20px] font-bold text-foreground">{s.value}</span>
              <span className="text-[12px] text-muted-foreground">{s.unit}</span>
            </div>
          </div>
        ))}
      </div>

      <Section
        title={`SKU packing · ${date}`}
        description="Every SKU, by category. Pick the batch each SKU was packed from, enter full cases (boxes) and any loose pieces, and the packing material used - item, quantity, per kg or per piece, and price. A SKU left at 0 wasn't packed. Save day when done."
        actions={
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find SKU or code"
                className="h-8 w-44 rounded-lg border border-border bg-white pr-2 pl-7 text-[12px] focus:border-foreground/40 focus:outline-none" />
            </div>
          </div>
        }
      >
        <div className="flex flex-wrap gap-1.5 border-b border-border px-4 py-2.5">
          {categories.map((c) => {
            const n = c === "All" ? skus.length : skus.filter((s) => s.category === c).length;
            return (
              <button key={c} onClick={() => setCategory(c)}
                className={`rounded-full border px-2.5 py-0.5 text-[12px] font-semibold ${category === c ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground hover:text-foreground"}`}>
                {c} <span className="font-normal opacity-70">{n}</span>
              </button>
            );
          })}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full whitespace-nowrap text-[13px]">
            <THead>
              <Th align="left">Product</Th>
              <Th align="left">Pack qty</Th>
              <Th align="left">Unit</Th>
              <Th align="left">Case</Th>
              <Th align="left">Batch</Th>
              <Th>Cases</Th>
              <Th>Loose pcs</Th>
              <Th>Total pcs</Th>
              <Th>Bulk used</Th>
              <Th align="left">From bulk</Th>
              <Th align="left">Packing material</Th>
              <Th>Material ₹</Th>
              <Th />
            </THead>
            <tbody>
              {groups.map((g) => (
                <GroupRows key={g.category} category={g.category} rows={g.rows}>
                  {g.rows.map((s) => {
                    const e = entries[s.pack_type_id];
                    const pcs = pcsOf(s);
                    const bulk = bulkOf(s);
                    const product = s.bulk_product_id ? productById.get(s.bulk_product_id) : undefined;
                    const single = s.pcs_per_case === 1;
                    const opts = batchesFor(s);
                    const need = needsBatch(s);
                    // counted in whole boxes: no loose pieces (left open only to clear any from before)
                    const noLoose = single || (s.cases_only && val(e.loose_pcs) === 0);
                    return (
                      <tr key={s.pack_type_id} className={`border-b border-border/70 hover:bg-muted/40 ${pcs > 0 ? "" : "text-muted-foreground"}`}>
                        <td className="max-w-80 px-3 py-1.5 text-foreground" title={s.name}>
                          <ProductCell p={s.label} size={28} />
                          {s.alt_packs ? <div className="mt-0.5 pl-9 text-[11px] font-semibold text-muted-foreground">{s.pack_type_name}</div> : null}
                          {s.batch_no ? (
                            <div className="mt-0.5 pl-9 text-[11px] text-muted-foreground">
                              Batch <span className="font-mono font-semibold text-foreground">{s.batch_no}</span>{s.ubd ? ` · UBD ${dayMonth(s.ubd)}` : ""}
                            </div>
                          ) : null}
                        </td>
                        <td className="num px-3 py-1.5 text-[12px]">{s.label.qty ?? "—"}</td>
                        <td className="px-3 py-1.5 text-[12px]">{s.label.unit ?? "—"}</td>
                        <td className="px-3 py-1.5 text-[12px]">
                          {single ? s.case_unit : `${s.case_unit} · ${s.pcs_per_case} pcs`}
                          {s.cases_only ? <span className="block text-[11px] text-muted-foreground">whole boxes only</span> : null}
                        </td>
                        <td className="px-1.5 py-1">
                          {s.made_outside ? (
                            <span className="text-[12px] text-muted-foreground" title="Made outside - its batches are entered separately">Made outside</span>
                          ) : opts.length ? (
                            <select value={e.batch} onChange={(ev) => set(s.pack_type_id, { batch: ev.target.value })} aria-label={`${s.name} batch`}
                              title={need ? "Choose the batch this SKU was packed from" : undefined}
                              className={`h-7 max-w-56 rounded-md border bg-white px-1.5 text-[12px] focus:border-foreground/40 focus:outline-none ${need ? "border-destructive font-semibold text-destructive" : "border-border text-foreground"}`}>
                              <option value="">{need ? "Choose batch" : "Batch…"}</option>
                              {opts.map((b) => <option key={b.id} value={b.id}>{batchLabel(b, !s.bulk_product_id)}</option>)}
                            </select>
                          ) : (
                            <span className="text-[12px] text-muted-foreground" title="No batch of this bulk product in the 14 days up to this day">No batch</span>
                          )}
                        </td>
                        <td className="px-1.5 py-1 text-right">
                          <input inputMode={s.cases_only ? "numeric" : "decimal"} value={e.cases} onFocus={(ev) => ev.target.select()}
                            onChange={(ev) => set(s.pack_type_id, { cases: ev.target.value })} className={cell} aria-label={`${s.name} ${s.cases_only ? "boxes" : "cases"}`} />
                        </td>
                        <td className="px-1.5 py-1 text-right">
                          <input inputMode="decimal" value={noLoose ? "—" : e.loose_pcs} disabled={noLoose} onFocus={(ev) => ev.target.select()}
                            onChange={(ev) => set(s.pack_type_id, { loose_pcs: ev.target.value })} className={cell}
                            title={single ? "Counted one piece at a time - enter it under Cases" : s.cases_only ? "Counted in whole boxes only - enter the boxes under Cases" : undefined}
                            aria-label={`${s.name} loose pieces`} />
                        </td>
                        <td className="num px-3 py-1.5 text-right font-semibold text-foreground">
                          {pcs <= 0 ? "—" : s.cases_only
                            ? <span title={`${formatNumber(pcs, 0)} pieces`}>{formatNumber(val(e.cases), 0)} {val(e.cases) === 1 ? "box" : "boxes"}<span className="block text-[11px] font-normal text-muted-foreground">{formatNumber(pcs, 0)} pcs</span></span>
                            : formatNumber(pcs, 0)}
                        </td>
                        <td className="num px-3 py-1.5 text-right">
                          {bulk !== null && pcs > 0 ? `${formatNumber(bulk, 1)} ${product?.unit ?? ""}` : "—"}
                        </td>
                        <td className="px-3 py-1.5 text-[12px]">
                          {product ? product.name : (
                            <button onClick={() => setSetup(s)} className="font-semibold text-foreground underline decoration-dashed underline-offset-2">
                              Not linked · set
                            </button>
                          )}
                        </td>
                        <td className="max-w-60 px-3 py-1.5">
                          <button onClick={() => setPacking(s)}
                            className="inline-flex max-w-full items-center gap-1.5 truncate rounded-md border border-border px-2 py-1 text-left text-[12px] hover:bg-muted"
                            title={effective(s).map((l) => `${l.name} ${l.qty} ${l.unit} @ ₹${l.price}`).join("\n") || "Add packing material"}>
                            <Package className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            {mats[s.pack_type_id].length
                              ? <span className="truncate font-semibold text-foreground">{mats[s.pack_type_id].map((l) => `${l.name} ${formatNumber(val(l.qty), l.unit === "kg" ? 2 : 0)} ${l.unit}`).join(" · ")}</span>
                              : pcs > 0 && effective(s).length
                              ? <span className="truncate text-muted-foreground">Standard · {effective(s).map((l) => `${l.name} ${formatNumber(val(l.qty), l.unit === "kg" ? 2 : 0)} ${l.unit}`).join(" · ")}</span>
                              : <span className="text-muted-foreground">{pcs > 0 ? "Add items" : "None"}</span>}
                          </button>
                        </td>
                        <td className={`num px-3 py-1.5 text-right ${mats[s.pack_type_id].length ? "" : "text-muted-foreground"}`}>{effective(s).length ? formatNumber(materialCost(effective(s)), 0) : "—"}</td>
                        <td className="px-2 py-1 text-right">
                          <button onClick={() => setSetup(s)} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" title={`Set up ${s.name}`}>
                            <Settings2 className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </GroupRows>
              ))}
              {groups.length === 0 ? <Empty colSpan={13}>No SKU matches.</Empty> : null}
            </tbody>
            <tfoot>
              <tr className="bg-muted/50 font-semibold">
                <td className="px-3 py-2" colSpan={8}>{totals.packed} SKUs packed · each counted in its own unit above</td>
                <td className="num px-3 py-2 text-right" colSpan={3}>{formatNumber(totals.kg, 0)} kg + {formatNumber(totals.litres, 0)} L of product</td>
                <td className="num px-3 py-2 text-right">{formatNumber(totals.material, 0)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      </Section>

      <div className="grid gap-5 lg:grid-cols-[3fr_2fr]">
        <Section
          title="Packed against yield"
          description="What the SKUs took out of each batch, against its yield on Daily batches, less what other days already packed from it."
        >
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-[13px]">
              <THead>
                <Th align="left">Batch</Th>
                <Th>Yield</Th>
                <Th>Packed</Th>
                <Th>Left unpacked</Th>
                <Th>SKUs</Th>
              </THead>
              <tbody>
                {reconcile.lines.map((l) => {
                  const left = l.yieldQty === null ? null : l.yieldQty - l.before - l.packed;
                  return (
                    <tr key={l.key} className="border-b border-border/70">
                      <td className="px-3 py-1.5 font-semibold text-foreground">
                        {l.name}
                        <span className="ml-1.5 text-[12px] font-normal text-muted-foreground">
                          {l.when ? `${dayMonth(l.when)}${l.when === today ? " (today)" : l.when === date ? " (same day)" : ""}` : "no batch picked"}
                          {l.before > 0 ? ` · ${formatNumber(l.before, 1)} ${l.unit} packed other days` : ""}
                        </span>
                      </td>
                      <td className="num px-3 py-1.5 text-right">
                        {l.yieldQty !== null && l.yieldQty > 0 ? `${formatNumber(l.yieldQty, 1)} ${l.unit}`
                          : <Link href={`/daily?date=${date}`} className="text-[12px] text-muted-foreground underline">{l.batch ? "Yield not entered" : "No batch"}</Link>}
                      </td>
                      <td className="num px-3 py-1.5 text-right">{formatNumber(l.packed, 1)} {l.unit}</td>
                      <td className={`num px-3 py-1.5 text-right ${left !== null && left < -0.05 ? "font-semibold text-destructive" : ""}`}>
                        {left === null || !l.yieldQty ? "—" : left < -0.05 ? `${formatNumber(-left, 1)} ${l.unit} over` : `${formatNumber(left, 1)} ${l.unit}`}
                      </td>
                      <td className="num px-3 py-1.5 text-right text-muted-foreground">{l.skus.size}</td>
                    </tr>
                  );
                })}
                {reconcile.lines.length === 0 ? <Empty colSpan={5}>No batch or packing for this day yet.</Empty> : null}
              </tbody>
            </table>
          </div>
          {reconcile.outside ? (
            <p className="border-t border-border px-4 py-2 text-[12px] text-muted-foreground">
              {reconcile.outside} packed SKU{reconcile.outside > 1 ? "s are" : " is"} made outside (UHT), so not taken out of our batches.
            </p>
          ) : null}
          {reconcile.unlinked ? (
            <p className="border-t border-border px-4 py-2 text-[12px] text-muted-foreground">
              {reconcile.unlinked} packed SKU{reconcile.unlinked > 1 ? "s aren't" : " isn't"} linked to a bulk product, so {reconcile.unlinked > 1 ? "they're" : "it's"} not counted above.
            </p>
          ) : null}
        </Section>

        <Section title="Recent packing days">
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-[13px]">
              <THead>
                <Th align="left">Date</Th>
                <Th>SKUs</Th>
                <Th>Material ₹</Th>
              </THead>
              <tbody>
                {history.map((d) => (
                  <tr key={d.day} className={`border-b border-border/70 hover:bg-muted/60 ${d.day === date ? "bg-muted/60" : ""}`}>
                    <td className="px-3 py-1.5">
                      <Link href={`/daily/sku?date=${d.day}`} className="font-semibold text-foreground hover:underline">{d.day}</Link>
                    </td>
                    <td className="num px-3 py-1.5 text-right">{d.skus}</td>
                    <td className="num px-3 py-1.5 text-right">{Number(d.material) ? formatNumber(Number(d.material), 0) : "—"}</td>
                  </tr>
                ))}
                {history.length === 0 ? <Empty colSpan={3}>No packing saved yet.</Empty> : null}
              </tbody>
            </table>
          </div>
        </Section>
      </div>

      <Dialog open={packing !== null} onOpenChange={(o) => { if (!o) setPacking(null); }}>
        <DialogContent className="sm:max-w-3xl">
          {packing ? (
            <MaterialBody
              key={packing.pack_type_id}
              sku={packing}
              pcs={unitsOf(packing)}
              lines={mats[packing.pack_type_id]}
              standard={stdLines(packing)}
              last={lastMaterials[packing.pack_type_id] ?? null}
              packaging={packaging}
              onSave={(lines) => {
                setMats((m) => ({ ...m, [packing.pack_type_id]: lines }));
                setDirty(true);
                setSavedAt(null);
                setPacking(null);
              }}
              onClose={() => setPacking(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={setup !== null} onOpenChange={(o) => { if (!o) setSetup(null); }}>
        <DialogContent className="sm:max-w-2xl">
          {setup ? <SkuSetup key={setup.pack_type_id} sku={setup} bulkProducts={bulkProducts} packaging={packaging} list={packingLists[setup.pack_type_id] ?? []} templates={templates} today={today} onDone={() => { setSetup(null); router.refresh(); }} onClose={() => setSetup(null)} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** A category's heading row, then its SKUs. */
function GroupRows({ category, rows, children }: { category: string; rows: SkuDayRow[]; children: React.ReactNode }) {
  return (
    <>
      <tr className="bg-muted/40">
        <td colSpan={13} className="px-3 pt-3 pb-1.5 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
          {category} <span className="font-normal normal-case tracking-normal">· {rows.length} SKU{rows.length > 1 ? "s" : ""}</span>
        </td>
      </tr>
      {children}
    </>
  );
}

/** One SKU's setup: case size, the bulk product it is filled from, how much one piece holds, and its packing list. */
function SkuSetup({
  sku, bulkProducts, packaging, list, templates, today, onDone, onClose,
}: {
  templates: PackTemplate[];
  today: string;
  sku: SkuDayRow;
  bulkProducts: BulkProduct[];
  packaging: PackagingOption[];
  list: PackingListLine[];
  onDone: () => void;
  onClose: () => void;
}) {
  // each line is a quantity, or a factor it is worked out from (g per piece, pieces per kg, pieces per item)
  type PackLine = { packaging_id: string; qty: string; per: "pc" | "case"; basis: Basis; factor: string };
  const fromSaved = (l: { packaging_id: string; qty: number; per: "pc" | "case"; basis: Basis; factor: number | null }): PackLine =>
    ({ packaging_id: l.packaging_id, qty: String(l.qty), per: l.per, basis: l.basis, factor: l.factor === null ? "" : String(l.factor) });
  const [packList, setPackList] = useState<PackLine[]>(() => list.map(fromSaved));
  const setLine = (i: number, patch: Partial<PackLine>) =>
    setPackList((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const qtyOf = (l: PackLine) => (l.basis === "qty" ? Number(l.qty) || 0 : qtyFromBasis(l.basis, Number(l.factor) || 0));
  const option = (id: string) => packaging.find((o) => o.id === id);
  const perPiece = packList.reduce((t, l) => {
    const o = option(l.packaging_id);
    const q = qtyOf(l);
    return t + (o?.last_price ?? 0) * (l.per === "case" ? q / Math.max(1, Number(sku.pcs_per_case)) : q);
  }, 0);
  const [pcs, setPcs] = useState(String(sku.pcs_per_case));
  const [casesOnly, setCasesOnly] = useState(sku.cases_only);
  const [madeOutside, setMadeOutside] = useState(sku.made_outside);
  const [bulk, setBulk] = useState(sku.bulk_product_id ?? "");
  const [perPc, setPerPc] = useState(sku.bulk_qty_per_pc === null ? "" : String(Number(sku.bulk_qty_per_pc)));
  const [packRate, setPackRate] = useState(sku.pack_rate_per_pc === null ? "" : String(Number(sku.pack_rate_per_pc)));
  const [active, setActive] = useState(sku.is_active);
  const [batchP, setBatchP] = useState(sku.batch_product ?? "");
  const [batchS, setBatchS] = useState(sku.batch_size ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const unit = bulkProducts.find((p) => p.id === bulk)?.unit ?? "kg / L";
  const label = "mb-1 block text-[11px] font-medium text-muted-foreground";

  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      start(async () => {
        // pack-type fields (sizes, batch letters, packing cost) on the pack-type; the bulk link on the SKU
        const res = await savePackType(sku.sku_id, {
          id: sku.pack_type_id, name: sku.pack_type_name || "Single", pieces: String(sku.pieces),
          pcs_per_case: pcs, case_unit: sku.case_unit, batch_product: batchP, batch_size: batchS,
          pack_rate_per_pc: packRate, cases_only: casesOnly, made_outside: madeOutside,
          master_sku_no: sku.master_sku_no != null ? String(sku.master_sku_no) : "", is_active: active,
        });
        if (!res.ok) { setError(res.error); return; }
        const resL = await saveSkuLink(sku.sku_id, { bulk_product_id: bulk, bulk_qty_per_pc: perPc, is_active: active || sku.alt_packs });
        if (!resL.ok) { setError(resL.error); return; }
        const res2 = await saveSkuPacking(sku.pack_type_id, packList);
        if (!res2.ok) { setError(res2.error); return; }
        onDone();
      });
    }}>
      <DialogHeader>
        <DialogTitle>{sku.name}{sku.alt_packs ? ` · ${sku.pack_type_name}` : ""}</DialogTitle>
        <DialogDescription>SKU {sku.code} · {sku.category}{sku.shelf_life_days ? ` · shelf life ${sku.shelf_life_days} days` : ""}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-4 px-5 py-4 sm:grid-cols-2">
        <label>
          <span className={label}>Pieces per {sku.case_unit}</span>
          <Input inputMode="numeric" value={pcs} onChange={(e) => setPcs(e.target.value)} className="h-9" />
        </label>
        <label className="flex items-center gap-2 self-end pb-2 text-[13px] text-foreground">
          <input type="checkbox" checked={casesOnly} onChange={(e) => setCasesOnly(e.target.checked)} className="size-4 accent-foreground" />
          Counted in whole boxes only (no loose pieces)
        </label>
        <label className="flex items-center gap-2 text-[13px] text-foreground sm:col-span-2">
          <input type="checkbox" checked={madeOutside} onChange={(e) => setMadeOutside(e.target.checked)} className="size-4 accent-foreground" />
          Made outside and bought in packed (like UHT) - no batch is asked when it is packed
        </label>
        {!madeOutside ? (
          <div className="sm:col-span-2">
            <span className={label}>Batch number letters</span>
            <div className="flex items-center gap-2">
              <Input aria-label="Batch product letter" maxLength={1} value={batchP} onChange={(e) => setBatchP(e.target.value.toUpperCase())} className="h-9 w-14 text-center font-mono" placeholder="—" />
              <Input aria-label="Batch size letter" maxLength={1} value={batchS} onChange={(e) => setBatchS(e.target.value.toUpperCase())} className="h-9 w-14 text-center font-mono" placeholder="—" />
              <span className="font-mono text-[13px] text-muted-foreground">{batchNo(today, batchP, batchS) ?? "no batch number"}</span>
            </div>
            <span className="mt-1 block text-[11px] text-muted-foreground">
              Product letter and size letter of the printed batch number (A · product · day · month · year · size). No two SKUs can share both.
            </span>
          </div>
        ) : null}
        <label>
          <span className={label}>Filled from bulk product</span>
          <select value={bulk} onChange={(e) => setBulk(e.target.value)} className="h-9 w-full rounded-lg border border-border bg-white px-2.5 text-[13px]">
            <option value="">Not linked</option>
            {bulkProducts.filter((p) => p.is_active || p.id === bulk).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.unit})</option>)}
          </select>
        </label>
        <label className="sm:col-span-2">
          <span className={label}>Bulk product in one piece ({unit})</span>
          <Input inputMode="decimal" value={perPc} onChange={(e) => setPerPc(e.target.value)} placeholder="e.g. 0.5" className="h-9 sm:w-40" />
          <span className="mt-1 block text-[11px] text-muted-foreground">
            How much of the bulk product goes into one piece - 0.5 for a 500 ml pouch of milk, 0.2 for a 200 g cup.
          </span>
        </label>
        <label className="sm:col-span-2">
          <span className={label}>Packing cost per piece (₹)</span>
          <Input inputMode="decimal" value={packRate} onChange={(e) => setPackRate(e.target.value)} placeholder="blank = use the packing list" className="h-9 sm:w-56" />
          <span className="mt-1 block text-[11px] text-muted-foreground">
            The plant&apos;s costed rate for one piece. When set, each day&apos;s packing cost is pieces packed × this rate and the list below is not used.
          </span>
        </label>
        <div className={`rounded-lg border border-border p-3 sm:col-span-2 ${packRate.trim() ? "opacity-60" : ""}`}>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[12px] font-semibold text-foreground">Packing material for one {sku.pcs_per_case > 1 ? "piece / case" : "piece"}</span>
            <span className="num text-[12px] text-muted-foreground">≈ ₹{formatNumber(perPiece, 2)} per piece at current rates</span>
          </div>
          <p className="mt-0.5 text-[11px] text-muted-foreground">Each day&apos;s material is worked out from this list and what was packed. Change it for a single day in the packing material box.</p>
          {(() => {
            const offered = templates.filter((t) => !t.bulk_product_id || t.bulk_product_id === bulk);
            return offered.length ? (
              <label className="mt-2 flex items-center gap-2 text-[12px] text-muted-foreground">
                Load a saved pack
                <select value="" onChange={(e) => {
                    const t = templates.find((x) => x.id === e.target.value);
                    if (t) setPackList(t.lines.map(fromSaved));
                  }}
                  className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-white px-2 text-[12px] text-foreground">
                  <option value="">Choose…</option>
                  {offered.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
            ) : null;
          })()}
          <div className="mt-2 space-y-2">
            {packList.map((l, i) => {
              const o = option(l.packaging_id);
              const itemUnit = o?.unit === "kg" ? "kg" : "pc";
              const q = qtyOf(l);
              const perCase = l.per === "case";
              const cost = (o?.last_price ?? 0) * q / (perCase ? Math.max(1, Number(sku.pcs_per_case)) : 1);
              // grams / pieces-per-kg only make sense for a weighed item
              const bases = (Object.keys(BASIS_LABEL) as Basis[]).filter((b) => itemUnit === "kg" ? b !== "share" : b === "qty" || b === "share");
              return (
                <div key={i} className="space-y-1">
                  <div className="grid grid-cols-[minmax(0,1fr)_8.5rem_7rem_8rem_auto] items-center gap-2">
                    <select value={l.packaging_id} onChange={(e) => setLine(i, { packaging_id: e.target.value })}
                      className="h-9 rounded-lg border border-border bg-white px-2 text-[13px]" aria-label="Packaging item">
                      <option value="">Choose item</option>
                      {packaging.map((p) => <option key={p.id} value={p.id}>{p.name} · ₹{formatNumber(p.last_price ?? 0, 2)}/{p.unit === "kg" ? "kg" : "pc"}</option>)}
                    </select>
                    <select value={l.basis} onChange={(e) => {
                        const basis = e.target.value as Basis;
                        // carry the current quantity across so the cost doesn't jump when the basis changes
                        const cur = qtyOf(l);
                        const factor = basis === "grams" ? cur * 1000 : basis === "qty" || cur <= 0 ? 0 : 1 / cur;
                        setLine(i, { basis, qty: String(cur), factor: factor > 0 ? String(Math.round(factor * 1e4) / 1e4) : l.factor });
                      }}
                      className="h-9 rounded-lg border border-border bg-white px-2 text-[12px]" aria-label="How the quantity is worked out">
                      {bases.map((b) => <option key={b} value={b}>{BASIS_LABEL[b]}</option>)}
                    </select>
                    <Input inputMode="decimal" value={l.basis === "qty" ? l.qty : l.factor}
                      onChange={(e) => setLine(i, l.basis === "qty" ? { qty: e.target.value } : { factor: e.target.value })}
                      className="h-9 text-right" aria-label={BASIS_LABEL[l.basis]} />
                    <div className="flex h-9 overflow-hidden rounded-lg border border-border text-[12px] font-semibold">
                      {(["pc", "case"] as const).map((p) => (
                        <button key={p} type="button" onClick={() => setLine(i, { per: p })}
                          className={`flex-1 ${l.per === p ? "bg-foreground text-background" : "bg-white text-muted-foreground"}`}>
                          per {p === "pc" ? "piece" : sku.case_unit.toLowerCase()}
                        </button>
                      ))}
                    </div>
                    <button type="button" onClick={() => setPackList((ls) => ls.filter((_, k) => k !== i))}
                      className="rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground" title="Remove"><Trash2 className="h-4 w-4" /></button>
                  </div>
                  {l.basis !== "qty" || !o ? (
                    <p className="pl-1 text-[11px] text-muted-foreground">
                      = {formatNumber(q, 6)} {itemUnit} {perCase ? `per ${sku.case_unit.toLowerCase()}` : "per piece"} · ≈ ₹{formatNumber(cost, 3)} per piece
                    </p>
                  ) : null}
                </div>
              );
            })}
            <button type="button" onClick={() => setPackList((ls) => [...ls, { packaging_id: "", qty: "1", per: "pc", basis: "qty", factor: "" }])}
              className="inline-flex items-center gap-1 text-[12px] font-semibold text-muted-foreground hover:text-foreground">
              <Plus className="h-3.5 w-3.5" /> Add item
            </button>
          </div>
        </div>
        <label className="flex items-center gap-2 text-[13px] sm:col-span-2">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          {sku.alt_packs ? `${sku.pack_type_name} is on the packing list` : "On the packing list"}
        </label>
        {error ? <p className="text-[12px] font-semibold text-destructive sm:col-span-2">{error}</p> : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={pending} className="bg-foreground text-background hover:bg-foreground/85">{pending ? "Saving…" : "Save"}</Button>
      </DialogFooter>
    </form>
  );
}

/**
 * The packing material one SKU used today: each item, how much, whether it is
 * counted per kg or per piece, and its price per that unit. Items come from the
 * Packaging master (with the last price used) or are typed in.
 */
function MaterialBody({
  sku, pcs, lines: saved, standard, last, packaging, onSave, onClose,
}: {
  sku: SkuDayRow;
  pcs: number;
  lines: MLine[];
  /** the SKU's standing packing list for what is packed today */
  standard: MLine[];
  last: { day: string; lines: PackMaterial[] } | null;
  packaging: PackagingOption[];
  onSave: (lines: MLine[]) => void;
  onClose: () => void;
}) {
  const blank = (): MLine => ({ packaging_id: null, name: "", qty: "", unit: "pcs", price: "" });
  const [lines, setLines] = useState<MLine[]>(() => (saved.length ? saved : standard.length ? standard : [blank()]));
  const update = (i: number, patch: Partial<MLine>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const used = new Set(lines.map((l) => l.packaging_id).filter(Boolean));
  const total = materialCost(lines);
  const label = "mb-1 block text-[11px] font-medium text-muted-foreground";
  const field = "h-9 w-full rounded-lg border border-border bg-white px-2.5 text-[13px] focus:border-foreground/40 focus:outline-none";
  const keep = lines.filter((l) => l.name.trim() || val(l.qty) > 0);

  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave(keep); }}>
      <DialogHeader>
        <DialogTitle>{sku.name}{sku.alt_packs ? ` · ${sku.pack_type_name}` : ""} · packing material</DialogTitle>
        <DialogDescription>
          What went into packing today&apos;s {sku.name}{pcs > 0 ? ` (${formatNumber(pcs, 0)} pcs)` : ""}: each item, the quantity,
          whether it&apos;s counted per kg or per piece, and the price. Save day afterwards.
        </DialogDescription>
      </DialogHeader>

      <div className="max-h-[65vh] space-y-3 overflow-auto px-5 py-4">
        {standard.length ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 text-[12px] text-muted-foreground">
            <span>Standard list for {formatNumber(pcs, 0)} pcs: {standard.map((l) => `${l.name} ${l.qty} ${l.unit}`).join(" · ")}</span>
            <button type="button" onClick={() => setLines(standard)} className="font-semibold text-foreground underline">Use standard list</button>
          </div>
        ) : null}
        {last && saved.length === 0 && !standard.length ? (
          <button type="button"
            onClick={() => setLines(last.lines.map(toLine))}
            className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-border px-3 py-1.5 text-[12px] font-semibold text-muted-foreground hover:bg-muted hover:text-foreground">
            <Copy className="h-3.5 w-3.5" /> Same as {last.day} · {last.lines.map((l) => l.name).join(", ")}
          </button>
        ) : null}

        {lines.map((l, i) => {
          const custom = !l.packaging_id && (l.custom || Boolean(l.name));
          return (
            <div key={i} className="rounded-lg border border-border bg-card p-4">
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
                <div>
                  <span className={label}>Item</span>
                  <select
                    value={l.packaging_id ?? (custom ? "__other" : "")}
                    onChange={(e) => {
                      const o = packaging.find((x) => x.id === e.target.value);
                      if (o) {
                        update(i, {
                          packaging_id: o.id, name: o.name, custom: false, unit: o.unit,
                          price: l.price || (o.last_price === null ? "" : String(Number(o.last_price))),
                        });
                      } else {
                        update(i, { packaging_id: null, custom: e.target.value === "__other", name: "" });
                      }
                    }}
                    className={field} aria-label="Item">
                    <option value="">Choose item</option>
                    {packaging.filter((o) => o.id === l.packaging_id || !used.has(o.id)).map((o) => (
                      <option key={o.id} value={o.id}>{o.name} (per {o.unit === "kg" ? "kg" : "piece"})</option>
                    ))}
                    <option value="__other">Other - type a name</option>
                  </select>
                  {custom ? (
                    <Input value={l.name} onChange={(e) => update(i, { name: e.target.value })} placeholder="Item name, e.g. Label" className="mt-2 h-9" autoFocus />
                  ) : null}
                </div>
                <label>
                  <span className={label}>Unit</span>
                  <div className="flex h-9 overflow-hidden rounded-lg border border-border text-[12px] font-semibold">
                    {(["pcs", "kg"] as const).map((u) => (
                      <button key={u} type="button" onClick={() => update(i, { unit: u })}
                        className={`flex-1 ${l.unit === u ? "bg-foreground text-background" : "bg-white text-muted-foreground hover:text-foreground"}`}>
                        {u === "kg" ? "Per kg" : "Per piece"}
                      </button>
                    ))}
                  </div>
                </label>
                <label>
                  <span className={label}>Quantity ({l.unit === "kg" ? "kg" : "pcs"})</span>
                  <input inputMode="decimal" value={l.qty} onFocus={(e) => e.target.select()} onChange={(e) => update(i, { qty: e.target.value })}
                    placeholder={l.unit === "pcs" && pcs > 0 ? String(pcs) : "0"} className={`${field} text-right`} aria-label="Quantity" />
                </label>
                <label>
                  <span className={label}>Price ₹ / {l.unit === "kg" ? "kg" : "piece"}</span>
                  <input inputMode="decimal" value={l.price} onFocus={(e) => e.target.select()} onChange={(e) => update(i, { price: e.target.value })}
                    placeholder="0.00" className={`${field} text-right`} aria-label="Price" />
                </label>
                <button type="button" onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))}
                  className="justify-self-end rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground" title="Remove item">
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
              <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2 rounded-md bg-muted/60 px-3 py-2">
                <span className="text-[12px] text-muted-foreground">
                  {formatNumber(val(l.qty), l.unit === "kg" ? 3 : 0)} {l.unit === "kg" ? "kg" : "pcs"} × ₹{formatNumber(val(l.price), 2)}
                  {pcs > 0 && lineAmount(l) > 0 ? ` · ₹${formatNumber(lineAmount(l) / pcs, 3)} per SKU piece` : ""}
                </span>
                <span className="num text-[15px] font-bold text-foreground">₹{formatNumber(lineAmount(l), 2)}</span>
              </div>
            </div>
          );
        })}

        <button type="button" onClick={() => setLines((ls) => [...ls, blank()])}
          className="inline-flex items-center gap-1 text-[12px] font-semibold text-muted-foreground hover:text-foreground">
          <Plus className="h-3.5 w-3.5" /> Another item
        </button>

        {keep.length ? (
          <div className="flex flex-wrap items-baseline justify-between gap-3 rounded-lg border border-foreground/15 bg-muted/40 px-4 py-3">
            <span className="text-[12px] font-semibold text-muted-foreground">
              Total packing material · {keep.length} item{keep.length > 1 ? "s" : ""}
              {pcs > 0 ? ` · ₹${formatNumber(total / pcs, 3)} per piece of ${sku.name}` : ""}
            </span>
            <span className="num text-[18px] font-bold text-foreground">₹{formatNumber(total, 2)}</span>
          </div>
        ) : null}
      </div>

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="submit" className="bg-foreground text-background hover:bg-foreground/85">Done</Button>
      </DialogFooter>
    </form>
  );
}
