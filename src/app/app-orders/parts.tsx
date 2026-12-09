import Link from "next/link";
import { Search } from "lucide-react";
import { Pill } from "@/components/cn/ui";
import { cn } from "@/lib/utils";
import { isAiOrder } from "@/lib/instamart/note";
import { STATUS_LABEL } from "@/lib/shop/pricing";
import { STEP_LABEL, type OrderStep } from "@/lib/dispatch/steps";

/** Pieces shared by the App orders pages. */

export const KINDS = [
  { key: "d2c", href: "/shop-orders", label: "D2C", long: "D2C - home delivery" },
  { key: "retailers", href: "/app-orders/retailers", label: "Retailers", long: "Retailers" },
  { key: "distributors", href: "/app-orders/distributors", label: "Distributors", long: "Distributors" },
] as const;
export type KindKey = (typeof KINDS)[number]["key"];

export const when = (d: Date | string) =>
  new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
export const dateOnly = (d: Date | string) =>
  new Date(d).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });

export const qty = (n: number) => (Number.isInteger(Number(n)) ? String(Number(n)) : Number(n).toFixed(2));

/** Order statuses are plain: no fill, a hairline border, the colour only in the small dot. */
export const PLAIN_PILL = "border-border bg-transparent text-foreground";

export const D2cStatus = ({ status }: { status: string }) => <Pill tone="neutral" className={PLAIN_PILL}>{STATUS_LABEL[status] ?? status}</Pill>;

export function TradeStatus({ status }: { status: string }) {
  return <Pill tone="neutral" className={PLAIN_PILL}>{status}</Pill>;
}

/** An order's step on its road (Pending -> Confirmed -> Dispatched -> Out for delivery -> Delivered), as one pill. */
export function StepPill({ step }: { step: OrderStep }) {
  const tone = ({ placed: "warning", confirmed: "info", dispatched: "brand", out_for_delivery: "brand", delivered: "success", not_delivered: "danger", cancelled: "neutral" } as const)[step];
  return <Pill tone={tone} className={PLAIN_PILL}>{STEP_LABEL[step]}</Pill>;
}

/** "Retailer app" / "Distributor app" / "Sales officer <name>": how a trade order came in. */
/** Who put the order in: the buyer itself (in its app), a sales officer (named), or the office (portal). */
export function placedVia(o: { appKind: string | null; bookedBy: string | null; notes?: string | null }) {
  if (!o.appKind) return "Portal";
  // booked for the officer from an Instamart PO mail (src/lib/instamart)
  if (o.appKind === "salesman") return `Sales officer${o.bookedBy ? ` ${o.bookedBy}` : ""}${isAiOrder(o.notes) ? " · AI" : ""}`;
  return o.appKind === "retailer" ? "Retailer (own app)" : "Distributor (own app)";
}

/** "Vamaa Dairy Pvt Ltd" for the company's own, else the super stockist / distributor's name with its type. */
export function ManagedBy({ o }: { o: { managedBy: string | null; managedByType: string | null } }) {
  if (!o.managedBy) return <span className="whitespace-nowrap font-medium text-primary">Vamaa Dairy Pvt Ltd</span>;
  return (
    <span>
      <span className="font-medium">{o.managedBy}</span>
      {o.managedByType ? <span className="block text-xs text-muted-foreground">{o.managedByType}</span> : null}
    </span>
  );
}

/** Status chips (links) plus a search box; both keep each other in the URL. */
export function Filters({ base, statuses, status, q, placeholder }: {
  base: string;
  statuses: Array<{ value: string; label: string; n?: number }>;
  status?: string;
  q?: string;
  placeholder: string;
}) {
  const href = (st?: string) => {
    const p = new URLSearchParams();
    if (st) p.set("status", st);
    if (q) p.set("q", q);
    return p.size ? `${base}?${p}` : base;
  };
  return (
    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
      <div className="flex flex-wrap gap-1.5 text-sm">
        {[{ value: "", label: "All" }, ...statuses].map((s) => (
          <Link
            key={s.value}
            href={href(s.value || undefined)}
            className={cn(
              "rounded-full border px-3 py-1",
              (status ?? "").toLowerCase() === s.value.toLowerCase() ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted",
            )}
          >
            {s.label}
            {s.n !== undefined ? <span className="ml-1 opacity-70">{s.n}</span> : null}
          </Link>
        ))}
      </div>
      <form action={base} className="relative md:w-80">
        {status ? <input type="hidden" name="status" value={status} /> : null}
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <input
          name="q"
          defaultValue={q}
          placeholder={placeholder}
          className="h-9 w-full rounded-lg border border-input bg-background pr-3 pl-8 text-sm outline-none focus:border-primary"
        />
      </form>
    </div>
  );
}

/** Label / value line for the detail panels; empty values are left out. */
export function Field({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  if (children === null || children === undefined || children === "") return null;
  return (
    <div className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-3 px-4 py-2 text-[13px]">
      <dt className="text-tertiary-foreground">{label}</dt>
      <dd className={cn("min-w-0 break-words font-medium text-foreground", mono && "font-mono text-[12px]")}>{children}</dd>
    </div>
  );
}

export function Stat({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[12px] text-tertiary-foreground">{label}</div>
      <div className="num text-lg font-semibold text-foreground">{value}</div>
      {sub ? <div className="text-[11px] text-tertiary-foreground">{sub}</div> : null}
    </div>
  );
}
