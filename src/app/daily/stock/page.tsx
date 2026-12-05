import Link from "next/link";
import { Warehouse } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { ProductCell } from "@/components/products/Product";
import { batchStock, type PackBatch, type SkuStock } from "@/lib/production/pack-batches";
import { today } from "@/lib/dates";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const dayShort = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short" });
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

/** Pieces in the SKU's own pack: "12 CRT + 5 pcs", or "40 pcs" for a SKU sold by the piece. */
function packs(pieces: number, s: { pcs_per_case: number; case_unit: string }) {
  if (s.pcs_per_case <= 1) return `${formatNumber(pieces, 0)} pcs`;
  const cases = Math.floor(pieces / s.pcs_per_case + 1e-9);
  const loose = Math.round(pieces - cases * s.pcs_per_case);
  return `${formatNumber(cases, 0)} ${s.case_unit}${loose ? ` + ${formatNumber(loose, 0)} pcs` : ""}`;
}

/** Finished-goods stock, batch by batch, from confirmed SKU packing. Sales are not taken off yet. */
export default async function BatchStockPage({ searchParams }: PageProps<"/daily/stock">) {
  const sp = await searchParams;
  const now = today();
  const expired = sp.show === "expired";
  const skus = await batchStock(now, expired);
  const batches = skus.reduce((t, s) => t + s.batches.length, 0);
  const chip = (on: boolean) => cn("rounded-full border px-3 py-1 text-sm", on ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted");
  const left = (b: PackBatch) => (b.ubd ? daysBetween(b.ubd, now) : null);

  return (
    <div className="flex flex-1 flex-col bg-background p-4 md:p-6">
      <div className="w-full space-y-4">
        <PageHeader
          icon={Warehouse}
          title="Stock · batch-wise"
          subtitle="What we packed and confirmed in SKU packing, batch by batch, until each batch's UBD. Sales are not taken off yet, so this is production in stock, not stock after sales."
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <Link href="/daily/stock" className={chip(!expired)}>In date</Link>
          <Link href="/daily/stock?show=expired" className={chip(expired)}>Past UBD (last 30 days)</Link>
          <span className="ml-2 text-[12px] text-muted-foreground">{skus.length} SKUs · {batches} batches</span>
        </div>

        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
              <tr>{["Product", "Stock", "Batches", expired ? "Last UBD" : "Next UBD", "Newest MFD"].map((h) => <th key={h} className="whitespace-nowrap px-3 py-2 font-semibold">{h}</th>)}</tr>
            </thead>
            {skus.map((s: SkuStock) => {
              const ubds = s.batches.map((b) => b.ubd).filter((u): u is string => !!u).sort();
              const next = expired ? ubds.at(-1) : ubds[0];
              return (
                <tbody key={s.sku_code} className="border-t border-border">
                  <tr className="align-middle">
                    <td className="min-w-64 px-3 py-1.5"><ProductCell p={s.label} size={28} /></td>
                    <td className="num whitespace-nowrap px-3 py-1.5 font-semibold text-foreground">{packs(s.pieces, s)}</td>
                    <td className="num px-3 py-1.5">{s.batches.length}</td>
                    <td className="whitespace-nowrap px-3 py-1.5">{next ? dayShort(next) : "—"}</td>
                    <td className="whitespace-nowrap px-3 py-1.5">{dayShort(s.batches.at(-1)!.mfd)}</td>
                  </tr>
                  {s.batches.map((b) => {
                    const d = left(b);
                    return (
                      <tr key={b.id} className="bg-muted/20 text-[12px] text-muted-foreground">
                        <td className="py-1 pl-12 pr-3 font-mono font-semibold text-foreground">{b.batch_no}</td>
                        <td className="num whitespace-nowrap px-3 py-1">{packs(b.pieces, s)}</td>
                        <td className="whitespace-nowrap px-3 py-1">MFD {dayShort(b.mfd)}</td>
                        <td className={cn("whitespace-nowrap px-3 py-1", d !== null && d <= 1 && "font-semibold text-destructive")}>
                          {b.ubd ? `UBD ${dayShort(b.ubd)}${d === null ? "" : d < 0 ? ` · ${-d} days past` : d === 0 ? " · today" : ` · ${d} days left`}` : "no shelf life"}
                        </td>
                        <td className="px-3 py-1">{b.shelf_days ? `${b.shelf_days} days shelf life` : ""}</td>
                      </tr>
                    );
                  })}
                </tbody>
              );
            })}
          </table>
          {skus.length === 0 ? <div className="px-3 py-10 text-center text-muted-foreground">{expired ? "No batch went past its UBD in the last 30 days." : "No packed batch is in date."}</div> : null}
        </div>
        <p className="text-[12px] text-muted-foreground">
          Each row under a product is one batch (one SKU packed on one day). UHT bought in packed has no batch of ours and is not shown.
          Every batch day by day: <Link href="/daily/batches" className="underline">Production · Batches</Link>.
        </p>
      </div>
    </div>
  );
}
