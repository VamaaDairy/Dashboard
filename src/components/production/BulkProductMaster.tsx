"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { saveBulkProduct, saveProductIngredients } from "@/app/daily/bulk-actions";
import { createSku, savePackType, deletePackType } from "@/app/daily/sku-actions";
import { ActionForm, Empty, Field, Section, SubmitButton, Text, THead, Th } from "@/components/tanks/ui";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { BulkProduct, IngredientOption, MasterSku, MasterPackType } from "@/lib/production/data";

const UNITS = ["kg", "g", "L", "ml", "pcs"];

/** The product master: every product made in bulk, and the ingredients each one is made with. */
export function BulkProductMaster({ products, options, skus }: { products: BulkProduct[]; options: IngredientOption[]; skus: MasterSku[] }) {
  const [editing, setEditing] = useState<BulkProduct | null>(null);

  return (
    <>
      <Section
        title="Products made in bulk"
        description="Each product's ingredient list is what the daily Production table asks quantities for. Ingredients themselves (names, rates, units) are managed under Rates & masters → Ingredients."
      >
        <ActionForm action={saveBulkProduct} resetOnSuccess className="flex flex-wrap items-end gap-2 border-b border-border px-4 py-3">
          <Field label="New product" width="w-56"><Text name="name" placeholder="e.g. Butter" required /></Field>
          <Field label="Unit" width="w-20">
            <select name="unit" defaultValue="kg" className="w-full rounded-lg border border-border bg-input/30 px-2 py-2 text-[13px]">
              <option value="kg">kg</option><option value="L">L</option>
            </select>
          </Field>
          <input type="hidden" name="is_active" value="on" />
          <SubmitButton>Add product</SubmitButton>
        </ActionForm>

        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <THead>
              <Th align="left">Product</Th>
              <Th align="left">Unit</Th>
              <Th align="left">Ingredients</Th>
              <Th />
            </THead>
            <tbody>
              {products.map((p) => (
                <tr key={p.id} className={`border-b border-border/70 hover:bg-muted/60 ${p.is_active ? "" : "text-muted-foreground"}`}>
                  <td className="px-3 py-2.5 font-semibold text-foreground">
                    {p.name}
                    {p.is_active ? null : <span className="ml-1.5 text-[10px] font-normal text-muted-foreground">inactive</span>}
                  </td>
                  <td className="px-3 py-2.5 text-muted-foreground">{p.unit}</td>
                  <td className="px-3 py-2">
                    {p.ingredients.length ? (
                      <div className="flex flex-wrap gap-1">
                        {p.ingredients.map((i) => (
                          <span key={i.ingredient_id} className="rounded-md bg-muted px-2 py-0.5 text-[12px] text-foreground">
                            {i.name}
                            {i.qty_formula ? ` = ${i.qty_formula}` : (i.qty !== null && i.qty !== undefined ? ` ${i.qty}` : "")}
                            {" "}<span className="text-muted-foreground">{i.unit}</span>
                          </span>
                        ))}
                      </div>
                    ) : <span className="text-[12px] text-muted-foreground">No ingredients set</span>}
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <button onClick={() => setEditing(p)} className="text-[12px] font-semibold text-muted-foreground hover:text-foreground">Edit</button>
                  </td>
                </tr>
              ))}
              {products.length === 0 ? <Empty colSpan={4}>No products yet - add one above.</Empty> : null}
            </tbody>
          </table>
        </div>
      </Section>

      <SkuPackTypeMaster products={products} skus={skus} />

      <Dialog open={editing !== null} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="max-w-lg">
          {editing ? <EditProduct key={editing.id} product={editing} options={options} onDone={() => setEditing(null)} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * SKUs and their pack-types. One SKU is one base product counted as one thing; a pack-type is how it is sold
 * (Single, Box of 6). Sales and stock roll up to the one SKU, so single and box count together.
 */
function SkuPackTypeMaster({ products, skus }: { products: BulkProduct[]; skus: MasterSku[] }) {
  const router = useRouter();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newProduct, setNewProduct] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const productName = (id: string | null) => products.find((p) => p.id === id)?.name ?? "—";
  const editingSku = skus.find((s) => s.id === editingId) ?? null;

  function addSku() {
    if (!newName.trim()) return;
    start(async () => {
      const r = await createSku({ name: newName.trim(), bulk_product_id: newProduct || undefined });
      if (!r.ok) { setError(r.error); return; }
      setNewName(""); setNewProduct(""); setError(null);
      router.refresh();
    });
  }

  return (
    <>
      <Section
        title="SKUs & pack-types"
        description="One SKU is one product counted as one thing. A pack-type is how it's packed and sold - Single, or Box of 6 - each with its own case size, batch code and packing. Single and box of the same product share the SKU, so sales add up together."
      >
        <div className="flex flex-wrap items-end gap-2 border-b border-border px-4 py-3">
          <Field label="New SKU" width="w-56"><Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Shrikhand" className="h-9" /></Field>
          <Field label="Filled from" width="w-48">
            <select value={newProduct} onChange={(e) => setNewProduct(e.target.value)} className="h-9 w-full rounded-lg border border-border bg-input/30 px-2 text-[13px]">
              <option value="">(no bulk product)</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <Button type="button" onClick={addSku} disabled={pending || !newName.trim()} className="bg-foreground text-background hover:bg-foreground/85">Add SKU</Button>
          {error ? <p className="w-full text-[12px] font-semibold text-destructive">{error}</p> : null}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <THead>
              <Th align="left">SKU</Th>
              <Th align="left">Filled from</Th>
              <Th align="left">Pack-types</Th>
              <Th />
            </THead>
            <tbody>
              {skus.map((s) => (
                <tr key={s.id} className={`border-b border-border/70 hover:bg-muted/60 ${s.is_active ? "" : "text-muted-foreground"}`}>
                  <td className="px-3 py-2.5 font-semibold text-foreground">
                    {s.name}{s.is_active ? null : <span className="ml-1.5 text-[10px] font-normal text-muted-foreground">inactive</span>}
                  </td>
                  <td className="px-3 py-2.5 text-muted-foreground">{productName(s.bulk_product_id)}</td>
                  <td className="px-3 py-2">
                    {s.pack_types.length ? (
                      <div className="flex flex-wrap gap-1">
                        {s.pack_types.map((t) => (
                          <span key={t.id} className={`rounded-md px-2 py-0.5 text-[12px] ${t.is_active ? "bg-muted text-foreground" : "bg-muted/50 text-muted-foreground line-through"}`}>
                            {t.name} <span className="text-muted-foreground">{t.case_unit}{t.pcs_per_case * t.pieces > 1 ? ` of ${t.pcs_per_case * t.pieces}` : ""}</span>
                            {t.batch_product && t.batch_size ? <span className="ml-1 text-muted-foreground">{t.batch_product}·{t.batch_size}</span> : null}
                            {t.master_sku_no ? <span className="ml-1 text-muted-foreground">#{t.master_sku_no}</span> : null}
                          </span>
                        ))}
                      </div>
                    ) : <span className="text-[12px] text-muted-foreground">No pack-types</span>}
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <button onClick={() => setEditingId(s.id)} className="text-[12px] font-semibold text-muted-foreground hover:text-foreground">Edit</button>
                  </td>
                </tr>
              ))}
              {skus.length === 0 ? <Empty colSpan={4}>No SKUs yet - add one above.</Empty> : null}
            </tbody>
          </table>
        </div>
      </Section>

      <Dialog open={editingId !== null} onOpenChange={(o) => { if (!o) setEditingId(null); }}>
        <DialogContent className="max-w-2xl">
          {editingSku ? <EditSkuPackTypes key={editingSku.id} sku={editingSku} onDone={() => setEditingId(null)} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

const BLANK_PT: Omit<MasterPackType, "id"> & { id?: string } = {
  name: "", pieces: 1, case_unit: "PCS", pcs_per_case: 1, batch_product: null, batch_size: null,
  pack_rate_per_pc: null, cases_only: false, made_outside: false, master_sku_no: null, is_active: true,
};

/** Add / edit / remove a SKU's pack-types (Single, Box of 6, ...). */
function EditSkuPackTypes({ sku, onDone }: { sku: MasterSku; onDone: () => void }) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function remove(id: string) {
    start(async () => {
      const r = await deletePackType(id);
      if (!r.ok) { setError(r.error); return; }
      setError(null); router.refresh();
    });
  }

  return (
    <div>
      <DialogHeader>
        <DialogTitle>{sku.name} — pack-types</DialogTitle>
        <DialogDescription>How this SKU is sold. Each pack-type has its own batch code and packing; sales and stock add up to the one SKU in base pieces.</DialogDescription>
      </DialogHeader>
      <div className="space-y-2 px-5 py-4">
        {sku.pack_types.map((t) => (
          <PackTypeForm key={t.id} skuId={sku.id} pt={t} onSaved={() => { setError(null); router.refresh(); }} onRemove={() => remove(t.id)} />
        ))}
        {sku.pack_types.length === 0 && !adding ? <p className="text-[12px] text-muted-foreground">No pack-types yet.</p> : null}
        {adding ? (
          <PackTypeForm skuId={sku.id} pt={{ ...BLANK_PT }} onSaved={() => { setAdding(false); setError(null); router.refresh(); }} onRemove={() => setAdding(false)} isNew />
        ) : (
          <button type="button" onClick={() => setAdding(true)} className="mt-1 h-8 w-full rounded-lg border border-dashed border-border bg-white px-2 text-[13px] text-muted-foreground hover:text-foreground">
            + Add a pack-type
          </button>
        )}
        {error ? <p className="text-[12px] font-semibold text-destructive">{error}</p> : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onDone}>Close</Button>
      </DialogFooter>
      {pending ? <span className="sr-only">Working…</span> : null}
    </div>
  );
}

/** One pack-type's inline editor. */
function PackTypeForm({ skuId, pt, onSaved, onRemove, isNew }: {
  skuId: string; pt: Omit<MasterPackType, "id"> & { id?: string }; onSaved: () => void; onRemove: () => void; isNew?: boolean;
}) {
  const [v, setV] = useState({
    name: pt.name, pieces: String(pt.pieces), pcs_per_case: String(pt.pcs_per_case), case_unit: pt.case_unit,
    batch_product: pt.batch_product ?? "", batch_size: pt.batch_size ?? "",
    pack_rate_per_pc: pt.pack_rate_per_pc != null ? String(pt.pack_rate_per_pc) : "",
    master_sku_no: pt.master_sku_no != null ? String(pt.master_sku_no) : "",
    cases_only: pt.cases_only, made_outside: pt.made_outside, is_active: pt.is_active,
  });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (k: keyof typeof v, val: string | boolean) => setV((x) => ({ ...x, [k]: val }));

  function save() {
    start(async () => {
      const r = await savePackType(skuId, {
        id: pt.id, name: v.name, pieces: v.pieces, pcs_per_case: v.pcs_per_case, case_unit: v.case_unit,
        batch_product: v.batch_product, batch_size: v.batch_size, pack_rate_per_pc: v.pack_rate_per_pc,
        master_sku_no: v.master_sku_no, cases_only: v.cases_only, made_outside: v.made_outside, is_active: v.is_active,
      });
      if (!r.ok) { setError(r.error); return; }
      setError(null); onSaved();
    });
  }

  const cell = "h-8 rounded-lg border border-border bg-white px-2 text-[13px]";
  return (
    <div className="rounded-lg border border-border p-2.5">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-[11px] font-semibold text-muted-foreground">Name
          <input value={v.name} onChange={(e) => set("name", e.target.value)} placeholder="Single / Box of 6" className={`${cell} mt-0.5 block w-32`} /></label>
        <label className="text-[11px] font-semibold text-muted-foreground">Pcs/unit
          <input value={v.pieces} onChange={(e) => set("pieces", e.target.value)} className={`${cell} mt-0.5 block w-16`} title="Leave at 1. More only when one loose unit is itself a bundle of pieces" /></label>
        <label className="text-[11px] font-semibold text-muted-foreground">Pcs/case
          <input value={v.pcs_per_case} onChange={(e) => set("pcs_per_case", e.target.value)} className={`${cell} mt-0.5 block w-16`} /></label>
        <label className="text-[11px] font-semibold text-muted-foreground">Case unit
          <input value={v.case_unit} onChange={(e) => set("case_unit", e.target.value)} className={`${cell} mt-0.5 block w-16`} /></label>
        <label className="text-[11px] font-semibold text-muted-foreground">Batch
          <div className="mt-0.5 flex gap-1">
            <input value={v.batch_product} onChange={(e) => set("batch_product", e.target.value.toUpperCase())} maxLength={1} className={`${cell} w-9 text-center`} title="Product letter" />
            <input value={v.batch_size} onChange={(e) => set("batch_size", e.target.value.toUpperCase())} maxLength={1} className={`${cell} w-9 text-center`} title="Size letter" />
          </div></label>
        <label className="text-[11px] font-semibold text-muted-foreground">Recibo #
          <input value={v.master_sku_no} onChange={(e) => set("master_sku_no", e.target.value)} className={`${cell} mt-0.5 block w-20`} title="Recibo sale code this pack-type maps to" /></label>
        <label className="text-[11px] font-semibold text-muted-foreground">Pack ₹/pc
          <input value={v.pack_rate_per_pc} onChange={(e) => set("pack_rate_per_pc", e.target.value)} className={`${cell} mt-0.5 block w-20`} /></label>
      </div>
      <p className="mt-1.5 text-[11px] text-muted-foreground">
        {Number(v.pcs_per_case) > 0 && Number(v.pieces) > 0 ? `1 ${v.case_unit || "case"} = ${Number(v.pcs_per_case) * Number(v.pieces)} piece${Number(v.pcs_per_case) * Number(v.pieces) === 1 ? "" : "s"} in stock and sales` : "Enter the pieces in one case"}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 text-[12px] text-muted-foreground"><input type="checkbox" checked={v.cases_only} onChange={(e) => set("cases_only", e.target.checked)} /> Whole boxes only</label>
        <label className="flex items-center gap-1.5 text-[12px] text-muted-foreground"><input type="checkbox" checked={v.made_outside} onChange={(e) => set("made_outside", e.target.checked)} /> Made outside</label>
        <label className="flex items-center gap-1.5 text-[12px] text-muted-foreground"><input type="checkbox" checked={v.is_active} onChange={(e) => set("is_active", e.target.checked)} /> Active</label>
        <div className="ml-auto flex items-center gap-2">
          {error ? <span className="text-[12px] font-semibold text-destructive">{error}</span> : null}
          <Button type="button" onClick={save} disabled={pending} className="h-7 bg-foreground px-3 text-background hover:bg-foreground/85">{pending ? "…" : isNew ? "Add" : "Save"}</Button>
          <button type="button" onClick={onRemove} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" title={isNew ? "Cancel" : "Remove pack-type"}><Trash2 className="h-4 w-4" /></button>
        </div>
      </div>
    </div>
  );
}

function EditProduct({ product, options, onDone }: { product: BulkProduct; options: IngredientOption[]; onDone: () => void }) {
  const router = useRouter();
  const [name, setName] = useState(product.name);
  const [unit, setUnit] = useState(product.unit);
  const [active, setActive] = useState(product.is_active);
  const [lines, setLines] = useState(product.ingredients.map((i) => ({
    ingredient_id: i.ingredient_id, name: i.name, unit: i.unit,
    qtyText: i.qty_formula ?? (i.qty !== null && i.qty !== undefined ? String(i.qty) : ""),
  })));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const available = options.filter((o) => !lines.some((l) => l.ingredient_id === o.id));

  function save() {
    start(async () => {
      const form = new FormData();
      form.set("id", product.id);
      form.set("name", name);
      form.set("unit", unit);
      if (active) form.set("is_active", "on");
      const a = await saveBulkProduct(form);
      if (!a.ok) { setError(a.error); return; }
      const b = await saveProductIngredients(product.id, lines.map((l) => {
        const t = l.qtyText.trim();
        const isNum = t !== "" && Number.isFinite(Number(t));
        return { ingredient_id: l.ingredient_id, unit: l.unit, qty: isNum ? Number(t) : null, qty_formula: t && !isNum ? t : null };
      }));
      if (!b.ok) { setError(b.error); return; }
      router.refresh();
      onDone();
    });
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); save(); }}>
      <DialogHeader>
        <DialogTitle>{product.name}</DialogTitle>
        <DialogDescription>Its name and unit, and the ingredients it&apos;s made with. Quantities are entered each day on Production.</DialogDescription>
      </DialogHeader>
      <div className="space-y-4 px-5 py-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex-1 text-[12px] font-semibold text-muted-foreground">
            Name
            <Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 h-9" required />
          </label>
          <label className="text-[12px] font-semibold text-muted-foreground">
            Unit
            <select value={unit} onChange={(e) => setUnit(e.target.value as "kg" | "L")} className="mt-1 block h-9 rounded-lg border border-border bg-white px-2 text-[13px]">
              <option value="kg">kg</option><option value="L">L</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 pb-2 text-[12px] font-semibold text-muted-foreground">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active
          </label>
        </div>

        <div>
          <div className="mb-1.5 text-[12px] font-semibold text-muted-foreground">Ingredients</div>
          <div className="space-y-1.5">
            {lines.map((l, i) => (
              <div key={l.ingredient_id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">{l.name}</span>
                <input
                  value={l.qtyText}
                  onChange={(e) => setLines((ls) => ls.map((x, k) => (k === i ? { ...x, qtyText: e.target.value } : x)))}
                  placeholder="qty / formula"
                  className="h-8 w-28 rounded-lg border border-border bg-white px-2 text-[13px]"
                  aria-label={`${l.name} quantity or formula`}
                  title="A number (e.g. 5.6) or a formula (e.g. batch_qty * 14%)"
                />
                <select
                  value={l.unit}
                  onChange={(e) => setLines((ls) => ls.map((x, k) => (k === i ? { ...x, unit: e.target.value } : x)))}
                  className="h-8 w-16 rounded-lg border border-border bg-white px-1.5 text-[13px]"
                  aria-label={`${l.name} unit`}
                >
                  {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                </select>
                <button type="button" onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))}
                  className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" title={`Remove ${l.name}`}>
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
            {lines.length === 0 ? <p className="text-[12px] text-muted-foreground">None yet.</p> : null}
          </div>
          <select
            value=""
            onChange={(e) => {
              const o = options.find((x) => x.id === e.target.value);
              if (o) setLines((ls) => [...ls, { ingredient_id: o.id, name: o.name, unit: o.unit && UNITS.includes(o.unit) ? o.unit : "kg", qtyText: "" }]);
            }}
            className="mt-2 h-8 w-full rounded-lg border border-dashed border-border bg-white px-2 text-[13px] text-muted-foreground"
            aria-label="Add an ingredient"
          >
            <option value="">+ Add an ingredient…</option>
            {available.map((o) => <option key={o.id} value={o.id}>{o.name}{o.unit ? ` (${o.unit})` : ""}</option>)}
          </select>
        </div>
        {error ? <p className="text-[12px] font-semibold text-destructive">{error}</p> : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={pending} className="bg-foreground text-background hover:bg-foreground/85">
          {pending ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}
