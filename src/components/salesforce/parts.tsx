import Link from "next/link";

export const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

/** "Dec 2026" for "2026-12-01". */
export const monthLabel = (m: string) => new Date(`${m}T00:00:00+05:30`).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

export function shiftMonth(m: string, by: number): string {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

/** ← Dec 2026 → links that keep the rest of the URL. */
export function MonthPicker({ month, href }: { month: string; href: (m: string) => string }) {
  const a = "rounded-md px-2 py-1 text-[13px] text-foreground/70 hover:bg-muted hover:text-foreground";
  return (
    <div className="inline-flex items-center gap-1">
      <Link href={href(shiftMonth(month, -1))} className={a} aria-label="Previous month">←</Link>
      <span className="min-w-20 text-center text-[14px] font-medium text-foreground">{monthLabel(month)}</span>
      <Link href={href(shiftMonth(month, 1))} className={a} aria-label="Next month">→</Link>
    </div>
  );
}

/** Achieved against a target, as a thin bar with the % beside it; just the amount when there is no target. */
export function Progress({ value, target }: { value: number; target: number | null }) {
  if (!target) return <span className="text-[13px] text-foreground/70">No target</span>;
  const pct = Math.round((value / target) * 100);
  return (
    <span className="inline-flex items-center gap-2">
      <span className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
        <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.min(100, pct)}%` }} />
      </span>
      <span className="text-[12px] tabular-nums text-foreground/70">{pct}%</span>
    </span>
  );
}

/** The designation, as a clear tag (GAIA CHAMPION ...). */
export function Designation({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return <span className="inline-flex items-center rounded-md bg-primary/10 px-1.5 py-px text-[11px] font-semibold tracking-wide text-primary uppercase">{children}</span>;
}
