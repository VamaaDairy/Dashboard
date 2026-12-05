import Link from "next/link";
import { Barcode } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { ProductCell } from "@/components/products/Product";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { packBatches, type PackBatch } from "@/lib/production/pack-batches";
import { addDays, today } from "@/lib/dates";
import { formatNumber } from "@/lib/format";

export const dynamic = "force-dynamic";

const ymd = (v: unknown, fallback: string) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fallback);
const dayLong = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });
const dayShort = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

/** Every batch we packed, day by day: one SKU on one day is one batch, with its batch number, MFD, UBD and shelf life. */
export default async function PackBatchesPage({ searchParams }: PageProps<"/daily/batches">) {
  const sp = await searchParams;
  const now = today();
  const to = ymd(sp.to, now);
  const from = ymd(sp.from, addDays(to, -6));
  const find = typeof sp.q === "string" ? sp.q.trim() : "";
  const rows = await packBatches(from <= to ? from : to, to, find);

  const days = new Map<string, PackBatch[]>();
  for (const r of rows) days.set(r.mfd, [...(days.get(r.mfd) ?? []), r]);
  const qty = (r: PackBatch) =>
    r.pcs_per_case > 1 ? `${formatNumber(r.cases, 0)} ${r.case_unit}${r.loose_pcs ? ` + ${formatNumber(r.loose_pcs, 0)} pcs` : ""}` : `${formatNumber(r.pieces, 0)} pcs`;

  return (
    <div className="flex flex-1 flex-col bg-background p-4 md:p-6">
      <div className="w-full space-y-4">
        <PageHeader
          icon={Barcode}
          title="Production · Batches"
          subtitle="Every SKU packed on a day is one batch. Its number is A · product · day · month · year · size, given when the day's packing is saved, and no two batches share one."
        />
        <form className="flex flex-wrap items-end gap-2" action="/daily/batches">
          <label className="text-[11px] font-medium text-muted-foreground">From
            <Input type="date" name="from" defaultValue={from} className="h-9 w-40" />
          </label>
          <label className="text-[11px] font-medium text-muted-foreground">To
            <Input type="date" name="to" defaultValue={to} className="h-9 w-40" />
          </label>
          <label className="text-[11px] font-medium text-muted-foreground">Batch no / SKU
            <Input name="q" defaultValue={find} placeholder="e.g. AA02EIO" className="h-9 w-48 font-mono" />
          </label>
          <Button type="submit" size="sm" className="h-9">Show</Button>
          {find ? <Link href={`/daily/batches?from=${from}&to=${to}`} className="pb-2 text-[12px] text-muted-foreground underline">Clear search</Link> : null}
        </form>
        <p className="text-[12px] text-muted-foreground">
          {rows.length} batches{find ? ` matching "${find}" (any day)` : ` from ${dayShort(from)} to ${dayShort(to)}`}
          {rows.some((r) => !r.batch_no && !r.made_outside) ? " · a batch with no number is a SKU without batch letters: set them in SKU packing → the SKU's setup" : ""}
        </p>

        {[...days.entries()].map(([day, list]) => (
          <section key={day} className="space-y-1.5">
            <h2 className="text-[13px] font-semibold text-foreground">
              <Link href={`/daily/sku?date=${day}`} className="hover:underline">{dayLong(day)}</Link>
              <span className="ml-2 font-normal text-muted-foreground">{list.length} batches</span>
            </h2>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-sm">
                <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
                  <tr>{["Product", "Batch no", "MFD", "UBD", "Shelf life", "Packed", "Filled from"].map((h) => <th key={h} className="whitespace-nowrap px-3 py-2 font-semibold">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {list.map((r) => (
                    <tr key={r.id} className="border-t border-border align-middle hover:bg-muted/40">
                      <td className="min-w-64 px-3 py-1.5"><ProductCell p={r.label} size={28} /></td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono font-semibold text-foreground">
                        {r.batch_no ?? <span className="font-sans text-[12px] font-normal text-muted-foreground">{r.made_outside ? "bought in packed" : "no letters set"}</span>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5">{dayShort(r.mfd)}</td>
                      <td className="whitespace-nowrap px-3 py-1.5">{r.ubd ? dayShort(r.ubd) : "—"}</td>
                      <td className="num whitespace-nowrap px-3 py-1.5">{r.shelf_days ? `${r.shelf_days} days` : "—"}</td>
                      <td className="num whitespace-nowrap px-3 py-1.5">{qty(r)}</td>
                      <td className="px-3 py-1.5 text-[12px] text-muted-foreground">{r.bulk ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))}
        {rows.length === 0 ? <div className="rounded-lg border border-border px-3 py-10 text-center text-muted-foreground">Nothing packed {find ? "with that batch number" : "on these days"}.</div> : null}
      </div>
    </div>
  );
}
