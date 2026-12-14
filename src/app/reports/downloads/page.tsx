import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { Download, FileDown } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { buttonVariants } from "@/components/ui/button";
import { userFromToken } from "@/lib/access-server";
import { periodFrom } from "@/lib/dash/period";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

/**
 * Download reports: one place to pull every master and report out as a file, the way the field team does it in
 * Recibo's "Download Reports". Each report streams straight from the page that owns it (the Content-Disposition
 * download), so the file is always the same one that page's Export button gives. Reports marked "for the period"
 * use the From / To dates above; the rest export the full master as it stands today.
 */

type Report = { title: string; desc: string; href: string; format: "CSV" | "XML"; dated?: boolean };
type Group = { id: string; label: string; note?: string; reports: Report[] };

/** The registry, with the live From / To filled into the reports that take a period. */
function groups(from: string, to: string): Group[] {
  const range = `from=${from}&to=${to}`;
  return [
    {
      id: "customers", label: "Customer masters",
      note: "The full Customer Master of each channel, every column, as it stands today.",
      reports: [
        { title: "Super stockists", desc: "Super stockists and who they serve.", href: "/customers/super-stockists/export", format: "CSV" },
        { title: "Distributors (GT / ATP)", desc: "General-trade and ATP distributors.", href: "/customers/distributors/export", format: "CSV" },
        { title: "MFS", desc: "Modern-format stores, by chain.", href: "/customers/mfs/export", format: "CSV" },
        { title: "Institutions", desc: "Hotels, canteens, caterers.", href: "/customers/institutions/export", format: "CSV" },
        { title: "PT / Parlours", desc: "Gaia parlours and PT outlets.", href: "/customers/pt/export", format: "CSV" },
        { title: "Retailers", desc: "Shops served by a distributor or SS.", href: "/customers/retailers/export", format: "CSV" },
        { title: "D2C customers", desc: "Everyone who shops in the Gaia app.", href: "/d2c/customers/export", format: "CSV" },
      ],
    },
    {
      id: "employees", label: "Employee masters",
      note: "The field and office team, every column, as it stands today.",
      reports: [
        { title: "Salesforce", desc: "Sales officers, ASMs and promoters.", href: "/employees/salesforce/export", format: "CSV" },
        { title: "Plant", desc: "Production, quality, store, dispatch.", href: "/employees/plant/export", format: "CSV" },
        { title: "Office", desc: "Accounts, HR, admin and management.", href: "/employees/office/export", format: "CSV" },
      ],
    },
    {
      id: "d2c-sales", label: "D2C sales", note: "App sales for the selected period.",
      reports: [
        { title: "Product-wise", desc: "Every product: qty, revenue, orders, customers.", href: `/d2c/reports/products/export?${range}`, format: "CSV", dated: true },
        { title: "Category-wise", desc: "Sales rolled up by product category.", href: `/d2c/reports/categories/export?${range}`, format: "CSV", dated: true },
        { title: "Date-wise", desc: "Every day: orders, items, revenue, cash, online.", href: `/d2c/reports/daily/export?${range}`, format: "CSV", dated: true },
        { title: "Customer-wise", desc: "Who bought, how often and how much.", href: `/d2c/reports/customers/export?${range}`, format: "CSV", dated: true },
        { title: "Payment-wise", desc: "Cash vs online, one-time vs subscription.", href: `/d2c/reports/payments/export?${range}`, format: "CSV", dated: true },
        { title: "Area-wise", desc: "Sales by delivery pincode.", href: `/d2c/reports/areas/export?${range}`, format: "CSV", dated: true },
      ],
    },
    {
      id: "orders", label: "Orders, returns & Tally",
      note: "Orders and billing. Tally files are for a single day — the 'To' date above.",
      reports: [
        { title: "D2C orders", desc: "Every Gaia-app order with its lines.", href: "/shop-orders/export", format: "CSV" },
        { title: "Sales returns register", desc: "Credit notes / sales returns for the period.", href: `/credit-note/export?${range}`, format: "CSV", dated: true },
        { title: "Labour", desc: "Daily labour entries for the period.", href: `/labour/export?${range}`, format: "CSV", dated: true },
        { title: "Sales invoices → Tally", desc: "The 'To' day's fixed-order invoices as one Tally XML.", href: `/route-orders/billing/xml?date=${to}`, format: "XML", dated: true },
        { title: "Customers & products → Tally", desc: "The 'To' day's masters as one Tally XML.", href: `/route-orders/billing/masters-xml?date=${to}`, format: "XML", dated: true },
      ],
    },
  ];
}

const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

export default async function DownloadReportsPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const me = await userFromToken((await cookies()).get("session")?.value);
  if (!me) redirect("/login");
  const sp = await searchParams;
  const { from, to } = periodFrom(sp);
  const all = groups(from, to);

  return (
    <div className="flex min-h-screen flex-1 flex-col bg-background p-4 md:p-6">
      <div className="w-full space-y-5">
        <PageHeader
          icon={FileDown}
          title="Download reports"
          subtitle="Pull every master and report out as a file — the same export each page gives, in one place."
        />

        {/* period for the reports marked "for the period"; the masters ignore it */}
        <form className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card p-4 shadow-xs">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-tertiary-foreground">From</span>
            <input type="date" name="from" defaultValue={from} className="h-9 rounded-md border border-input bg-background px-3 text-sm" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-tertiary-foreground">To</span>
            <input type="date" name="to" defaultValue={to} className="h-9 rounded-md border border-input bg-background px-3 text-sm" />
          </label>
          <button type="submit" className={cn(buttonVariants(), "h-9")}>Apply period</button>
          <p className="ml-auto self-center text-xs text-tertiary-foreground">
            Period reports use {day(from)} – {day(to)}. Masters export in full.
          </p>
        </form>

        {/* group jump chips, Recibo-style */}
        <div className="flex flex-wrap gap-2">
          {all.map((g) => (
            <a key={g.id} href={`#${g.id}`}
              className="rounded-full border border-border bg-card px-3 py-1 text-sm font-medium text-foreground hover:border-border-brand hover:bg-accent">
              {g.label} <span className="text-tertiary-foreground">{g.reports.length}</span>
            </a>
          ))}
        </div>

        <div className="space-y-6">
          {all.map((g) => (
            <section key={g.id} id={g.id} className="scroll-mt-4 overflow-hidden rounded-lg border border-border bg-card shadow-xs">
              <div className="border-b border-border bg-accent/40 px-4 py-3">
                <h2 className="text-sm font-semibold text-foreground">{g.label}</h2>
                {g.note && <p className="mt-0.5 text-xs text-tertiary-foreground">{g.note}</p>}
              </div>
              <ul className="divide-y divide-border">
                {g.reports.map((r) => (
                  <li key={r.title} className="flex items-center gap-3 px-4 py-3 hover:bg-accent/30">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-foreground">{r.title}</span>
                        <span className={cn(
                          "rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                          r.format === "XML" ? "bg-warning/15 text-warning-foreground" : "bg-primary/10 text-primary",
                        )}>{r.format}</span>
                        {r.dated && <span className="text-[10px] font-medium uppercase tracking-wide text-tertiary-foreground">for the period</span>}
                      </div>
                      <p className="mt-0.5 truncate text-xs text-tertiary-foreground">{r.desc}</p>
                    </div>
                    <a href={r.href} className={cn(buttonVariants({ variant: "outline" }), "h-8 shrink-0")}>
                      <Download className="size-4" /> Download
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
