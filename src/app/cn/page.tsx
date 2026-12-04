import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { buttonVariants } from "@/components/ui/button";
import { ComplaintList } from "@/components/cn/ComplaintList";
import { CnFilters } from "@/components/cn/CnFilters";
import { listComplaints, type Complaint } from "@/lib/cn/data";
import { OPEN_STAGES, rupees, tatOf } from "@/lib/cn/sop";
import { today } from "@/lib/dates";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const VIEWS: { key: string; label: string; test: (c: Complaint, today: string) => boolean }[] = [
  { key: "", label: "All", test: () => true },
  { key: "open", label: "Open", test: (c: Complaint) => OPEN_STAGES.includes(c.stage as never) },
  { key: "late", label: "Overdue", test: (c: Complaint, t: string) => ["overdue", "escalated"].includes(tatOf(c, t).state) },
  { key: "closed", label: "Closed", test: (c: Complaint) => c.stage === "closed" },
  { key: "rejected", label: "Rejected", test: (c: Complaint) => c.stage === "rejected" },
];

/** Each app's complaints on their own (the D2C and Distributor & Retail sections link here), or all of them. */
const SOURCES: Record<string, { title: string; subtitle: string; test: (c: Complaint) => boolean }> = {
  d2c: { title: "Gaia app complaints", subtitle: "Complaints customers raised in the Gaia (D2C) app, through to the refund or rejection.", test: (c) => c.source === "d2c" },
  trade: {
    title: "Distributor & retailer complaints",
    subtitle: "Complaints from the Gaia Distributors app (distributors and retailers) and those sales officers raised for them, through to the sales return or rejection.",
    test: (c) => c.source === "distributor" || c.source === "salesforce",
  },
  dashboard: { title: "Complaints registered in the office", subtitle: "Complaints entered here in the dashboard.", test: (c) => c.source === "dashboard" },
};

export default async function ComplaintsPage({ searchParams }: PageProps<"/cn">) {
  const sp = await searchParams;
  const get = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim() : "");
  const view = VIEWS.find((v) => v.key === get("view")) ?? VIEWS[0];
  const dept = get("dept");
  const source = SOURCES[get("source")] ? get("source") : "";
  const from = source ? SOURCES[source] : null;
  const q = get("q").toLowerCase();
  const now = today();

  const all = (await listComplaints()).filter((c) => !from || from.test(c));
  const base = all.filter((c) => (!dept || c.department === dept) && (!q || [
    c.complaint_no, c.customer_name, c.invoice_no, c.product_name, c.batch_no, c.category, c.cn_number,
  ].filter(Boolean).join(" ").toLowerCase().includes(q)));
  const rows = base.filter((c) => view.test(c, now));

  const open = all.filter((c) => VIEWS[1].test(c, now));
  const late = open.filter((c) => VIEWS[2].test(c, now));
  const toApprove = all.filter((c) => c.stage === "recommended");
  const toPost = all.filter((c) => c.stage === "approved");
  const exposure = open.reduce((t, c) => t + (c.claim_value ?? 0), 0);

  const href = (v: string) => {
    const qs = new URLSearchParams();
    if (v) qs.set("view", v);
    if (dept) qs.set("dept", dept);
    if (source) qs.set("source", source);
    if (q) qs.set("q", get("q"));
    return qs.size ? `/cn?${qs}` : "/cn";
  };

  return (
    <div className="flex flex-1 flex-col bg-background p-4 md:p-6">
      <div className="mx-auto w-full max-w-7xl space-y-5">
        <PageHeader
          title={from?.title ?? "Complaints & sales returns"}
          subtitle={from?.subtitle ?? "Every sales return starts from a registered complaint, a root cause and a named owner."}
          actions={<Link href="/cn/new" className={buttonVariants({ variant: "primary" })}>Register complaint</Link>}
        />

        {/* four plain figures in one row, split by hairlines */}
        <dl className="grid grid-cols-2 border-y border-border lg:grid-cols-4">
          <Figure label="Open" value={open.length} note={`${rupees(exposure)} claimed`} />
          <Figure label="Overdue" value={late.length} note={late.length ? "Past the TAT of their stage" : "Everything on track"} href={href("late")} alert={late.length > 0} />
          <Figure label="Awaiting approval" value={toApprove.length} note={rupees(toApprove.reduce((t, c) => t + (c.recommended_value ?? 0), 0))} href="/cn/approvals" />
          <Figure label="Awaiting posting" value={toPost.length} note={rupees(toPost.reduce((t, c) => t + (c.approved_value ?? 0), 0))} href="/cn/finance" />
        </dl>

        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <nav className="flex gap-1 overflow-x-auto border-b border-border [scrollbar-width:none] xl:border-0">
            {VIEWS.map((v) => {
              const on = v.key === view.key;
              return (
                <Link key={v.key} href={href(v.key)} aria-current={on ? "page" : undefined}
                  className={cn(
                    "relative flex shrink-0 items-center gap-1.5 px-3 py-2 text-[13px] font-medium transition-colors xl:rounded-md xl:py-1.5",
                    on ? "text-foreground after:absolute after:inset-x-3 after:-bottom-px after:h-0.5 after:bg-foreground xl:bg-muted xl:after:hidden" : "text-tertiary-foreground hover:text-foreground",
                  )}>
                  {v.label}
                  <span className="num text-[11px] text-tertiary-foreground">{base.filter((c) => v.test(c, now)).length}</span>
                </Link>
              );
            })}
          </nav>
          <CnFilters />
        </div>

        <ComplaintList title="Complaints" rows={rows} today={now} empty="No complaints match" />
      </div>
    </div>
  );
}

/** One figure of the row: label, number, a short note; a link where it opens a list. */
function Figure({ label, value, note, href, alert }: { label: string; value: number; note: string; href?: string; alert?: boolean }) {
  const body = (
    <>
      <dt className="text-[12px] text-tertiary-foreground">{label}</dt>
      <dd className={cn("num mt-1 text-2xl font-semibold leading-none", alert ? "text-primary" : "text-foreground")}>{value}</dd>
      <dd className="mt-1.5 truncate text-[12px] text-tertiary-foreground">{note}</dd>
    </>
  );
  const cls = "block min-w-0 px-4 py-4 [&:not(:first-child)]:border-l border-border max-lg:[&:nth-child(3)]:border-l-0 max-lg:[&:nth-child(n+3)]:border-t";
  return href ? <Link href={href} className={cn(cls, "hover:bg-muted/40")}>{body}</Link> : <div className={cls}>{body}</div>;
}
