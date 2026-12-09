"use client";

import { Fragment, useMemo, useRef, useState, useTransition } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { saveBatchesAction } from "../actions";

/** One line of a bill still to be made: the batch number goes on it. */
export interface BatchRow {
  /** the bill's key and the Tally item: the line */
  key: string;
  item: string;
  sku: string;
  product: string;
  /** product order in the master */
  sort: number;
  party: string;
  route: string | null;
  qty: string;
  pieces: number;
  batch: string;
}

const BLACK = "bg-foreground text-background hover:bg-foreground/85";
const id = (r: { key: string; item: string }) => `${r.key}\u0000${r.item}`;

/**
 * Batch numbers for the day's bills before they are made, line by line. Lines are grouped by product (or by customer);
 * type a batch and press Enter to go to the next line. Blank is Primary Batch. Each one is saved as you leave it.
 */
export function BatchSheet({ date, rows, recent, canEdit }: { date: string; rows: BatchRow[]; recent: Record<string, string[]>; canEdit: boolean }) {
  const [by, setBy] = useState<"product" | "customer">("product");
  const [find, setFind] = useState("");
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(rows.map((r) => [id(r), r.batch])));
  const [saved, setSaved] = useState<Record<string, string>>(() => Object.fromEntries(rows.map((r) => [id(r), r.batch])));
  const [state, setState] = useState<Record<string, "saving" | "saved" | string>>({});
  const [, start] = useTransition();
  const box = useRef<HTMLDivElement>(null);

  const q = find.trim().toLowerCase();
  const shown = useMemo(() => rows.filter((r) => !q || `${r.sku} ${r.product} ${r.item} ${r.party} ${r.route ?? ""}`.toLowerCase().includes(q)), [rows, q]);
  const groups = useMemo(() => {
    const m = new Map<string, { title: string; sub: string; rows: BatchRow[] }>();
    const sorted = [...shown].sort((a, b) => by === "product"
      ? a.sort - b.sort || a.item.localeCompare(b.item) || (a.route ?? "~").localeCompare(b.route ?? "~") || a.party.localeCompare(b.party)
      : (a.route ?? "~").localeCompare(b.route ?? "~") || a.party.localeCompare(b.party) || a.sort - b.sort);
    for (const r of sorted) {
      const k = by === "product" ? r.item : r.key;
      if (!m.has(k)) m.set(k, { title: by === "product" ? `${r.sku} ${r.product}` : r.party, sub: by === "product" ? r.item : r.route ?? "No route", rows: [] });
      m.get(k)!.rows.push(r);
    }
    return [...m.entries()];
  }, [shown, by]);

  // offered while typing: Tally's recent batches of the item, then those typed today for it
  const options = (item: string) => {
    const today = rows.filter((r) => r.item === item).map((r) => values[id(r)]?.trim()).filter(Boolean);
    return [...new Set([...today, ...(recent[item.trim().toLowerCase()] ?? [])])];
  };

  const save = (list: BatchRow[], batch: string) => {
    const b = batch.trim();
    const todo = list.filter((r) => (saved[id(r)] ?? "") !== b);
    if (!todo.length) return;
    setState((s) => ({ ...s, ...Object.fromEntries(todo.map((r) => [id(r), "saving"])) }));
    start(async () => {
      const res = await saveBatchesAction(date, todo.map((r) => ({ key: r.key, item: r.item })), b);
      setState((s) => ({ ...s, ...Object.fromEntries(todo.map((r) => [id(r), res.ok ? "saved" : res.error])) }));
      if (res.ok) setSaved((s) => ({ ...s, ...Object.fromEntries(todo.map((r) => [id(r), b])) }));
    });
  };

  const next = (el: HTMLInputElement) => {
    const all = [...(box.current?.querySelectorAll<HTMLInputElement>("input[data-batch]") ?? [])];
    all[all.indexOf(el) + 1]?.focus();
  };

  const done = rows.filter((r) => (saved[id(r)] ?? "").trim()).length;

  return (
    <section className="space-y-6" ref={box}>
      <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
        <div className="flex gap-6 text-[14px]">
          {(["product", "customer"] as const).map((k) => (
            <button key={k} type="button" onClick={() => setBy(k)}
              className={cn("font-semibold", by === k ? "underline decoration-2 underline-offset-8" : "opacity-60 hover:opacity-100")}>
              By {k}
            </button>
          ))}
        </div>
        <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a product, customer or route" className="h-9 w-72" />
        <p className="text-[13px] tabular-nums">{done} of {rows.length} lines have a batch number. The rest go on Primary Batch.</p>
      </div>
      <p className="text-[13px]">Type the batch and press Enter to go to the next line. Leave it blank for Primary Batch. Each one is saved as you go.</p>

      {groups.map(([k, g]) => (
        <Fragment key={k}>
          <Group title={g.title} sub={g.sub} rows={g.rows} by={by} canEdit={canEdit} options={by === "product" ? options(g.rows[0].item) : []}
            onAll={(b) => { setValues((v) => ({ ...v, ...Object.fromEntries(g.rows.map((r) => [id(r), b])) })); save(g.rows, b); }}>
            {g.rows.map((r) => {
              const v = values[id(r)] ?? "";
              const st = state[id(r)];
              return (
                <tr key={id(r)} className="align-middle">
                  <td className="py-1 pr-6">{by === "product" ? r.party : <><span className="font-mono">{r.sku}</span> {r.product}</>}</td>
                  <td className="py-1 pr-6">{by === "product" ? r.route ?? "No route" : r.item}</td>
                  <td className="whitespace-nowrap py-1 pr-6 text-right tabular-nums">{r.qty}</td>
                  <td className="py-1 pr-4">
                    <Input data-batch value={v} disabled={!canEdit} list={`b-${r.item}`} placeholder="Primary Batch" autoComplete="off"
                      onChange={(e) => setValues((s) => ({ ...s, [id(r)]: e.target.value.toUpperCase() }))}
                      onBlur={() => save([r], v)}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); save([r], v); next(e.currentTarget); } }}
                      className="h-8 w-48 font-mono uppercase placeholder:font-sans placeholder:normal-case" />
                  </td>
                  <td className="w-28 py-1 text-[12px]">{st === "saving" ? "Saving…" : st === "saved" ? "Saved" : st ?? ""}</td>
                </tr>
              );
            })}
          </Group>
        </Fragment>
      ))}
      {!groups.length ? <p className="py-4 text-[14px]">{rows.length ? "Nothing matches." : "No bills to make for this date."}</p> : null}

      {[...new Set(rows.map((r) => r.item))].map((item) => (
        <datalist key={item} id={`b-${item}`}>{options(item).map((o) => <option key={o} value={o} />)}</datalist>
      ))}
    </section>
  );
}

/** A product (or a customer's bill) and its lines; for a product, one batch can be put on every line at once. */
function Group({ title, sub, rows, by, canEdit, options, onAll, children }: {
  title: string; sub: string; rows: BatchRow[]; by: "product" | "customer"; canEdit: boolean; options: string[]; onAll: (b: string) => void; children: React.ReactNode;
}) {
  const [all, setAll] = useState("");
  const pieces = rows.reduce((s, r) => s + r.pieces, 0);
  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2 pb-1">
        <h3 className="text-[15px] font-semibold">{title}</h3>
        <span className="text-[13px]">{sub}</span>
        <span className="text-[13px] tabular-nums">{rows.length} {by === "product" ? `bill${rows.length === 1 ? "" : "s"}, ${pieces} pieces` : `line${rows.length === 1 ? "" : "s"}`}</span>
        {by === "product" && canEdit && rows.length > 1 ? (
          <form className="ml-auto flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); onAll(all.trim()); }}>
            <Input value={all} onChange={(e) => setAll(e.target.value.toUpperCase())} list={`all-${rows[0].item}`} placeholder="Same batch for all" className="h-8 w-48 font-mono uppercase placeholder:font-sans placeholder:normal-case" />
            <datalist id={`all-${rows[0].item}`}>{options.map((o) => <option key={o} value={o} />)}</datalist>
            <Button type="submit" size="sm" className={BLACK}>Put on all {rows.length}</Button>
          </form>
        ) : null}
      </div>
      <table className="w-full text-left text-[13px]">
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
