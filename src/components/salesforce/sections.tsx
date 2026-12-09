import Link from "next/link";
import { Card, Empty, Table, td, tdNum } from "@/components/profile/parts";
import { Progress, inr, monthLabel } from "@/components/salesforce/parts";
import { OfficerMapView, type Outlet } from "@/components/salesforce/OfficerMapView";
import { plannedRoute, salesDay, salesMonth } from "@/lib/salesforce/profile";
import { GROUPS, GROUP_LABEL, salesReport, type Group, type SalesFilter } from "@/lib/salesforce/report";
import { monthStart, targetMonths } from "@/lib/salesforce/targets";
import { OUTCOME_LABEL, OUTCOMES } from "@/lib/salesforce/outcomes";
import { cn } from "@/lib/utils";

/**
 * The sales team's sections, each on its own: field activity (the day on the map, the planned route, outlet visits),
 * the target, and sales cut every way. Used by Salesforce > Field activity / Sales and by each person's profile.
 */

export const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const shiftDay = (d: string, by: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + by); return x.toISOString().slice(0, 10); };
export const longDay = (d: string) => new Date(`${d}T00:00:00+05:30`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

function Fact({ label, value, note }: { label: string; value: React.ReactNode; note?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[12px] text-tertiary-foreground">{label}</div>
      <div className="mt-0.5 text-[18px] font-semibold tracking-tight text-foreground tabular-nums">{value}</div>
      {note ? <div className="text-[12px] text-tertiary-foreground">{note}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------- field activity

/**
 * One officer's day, map first: the map fills the page with who and when floating on it (the day's figures, the day
 * before / after); below it, a search across their customers and the customers one by one; then the planned route.
 */
export async function OfficerDay({ uid, date, href, who }: {
  uid: string;
  /** null = today */
  date: string | null;
  /** kept for older links (?retailers=1); every kind is on the map now, with its own switch */
  retailers?: boolean;
  href: (patch: { date?: string | null; retailers?: boolean }) => string;
  /** the person, at the top of the floating card (name, designation, back link) */
  who?: React.ReactNode;
}) {
  const day = await salesDay(uid, date, true);
  const [plan, mon] = await Promise.all([plannedRoute(uid, day.date), salesMonth(uid)]);
  const lastSeen = day.points.length ? day.points[day.points.length - 1] : null;
  const visited = day.parties.filter((p) => p.visit).length;
  const onLocation = day.parties.filter((p) => p.visit?.verified).length;
  const ordered = day.parties.filter((p) => p.orders.length).length;
  const planVisited = plan.stops.filter((x) => x.visited).length;
  const outlets: Outlet[] = day.parties.map((p) => ({
    uid: p.uid, name: p.name, kind: p.kind, retail: p.retail, parent: p.parent, area: p.area, lat: p.lat, lng: p.lng, state: p.state,
    visit: p.visit,
    orders: p.orders.map((o) => ({ uid: o.uid, orderId: o.orderId, value: o.value, placedBy: o.placedBy, by: o.by })),
  }));
  const fig = (label: string, value: string, note?: string) => (
    <div className="min-w-0">
      <div className="text-[11px] text-tertiary-foreground">{label}</div>
      <div className="text-[15px] font-semibold leading-tight tabular-nums text-foreground">{value}</div>
      {note ? <div className="truncate text-[11px] text-tertiary-foreground">{note}</div> : null}
    </div>
  );

  const info = (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2 text-[12.5px]">
        <Link href={href({ date: shiftDay(day.date, -1) })} className="rounded px-1.5 py-0.5 hover:bg-muted" aria-label="Day before">←</Link>
        <span className="font-medium text-foreground">{longDay(day.date)}</span>
        <Link href={href({ date: shiftDay(day.date, 1) })} className="rounded px-1.5 py-0.5 hover:bg-muted" aria-label="Next day">→</Link>
        {date ? <Link href={href({ date: null })} className="text-primary hover:underline">Today</Link> : null}
      </div>
      <div className="grid grid-cols-4 gap-3">
        {fig("Punched in", day.punchIn ? time(day.punchIn.at) : "No", day.punchOut ? `out ${time(day.punchOut.at)}` : day.punchIn ? "day on" : undefined)}
        {fig("Last seen", lastSeen ? time(lastSeen.at) : "", day.points.length ? `${day.km} km` : undefined)}
        {fig("Visits", String(visited), `${onLocation} on location`)}
        {fig("Ordered", String(ordered), `${s(mon.workingDays, "day")} this month`)}
      </div>
      {plan.beats.length ? (
        <div className="text-[11.5px] text-tertiary-foreground">Planned: {plan.beats.join(", ")} · {planVisited} of {s(plan.stops.length, "stop")} visited</div>
      ) : null}
    </div>
  );

  return (
    <>
      <OfficerMapView
        title={who}
        info={info}
        outlets={outlets}
        track={day.points.map((p) => ({ lat: p.lat, lng: p.lng }))}
        planned={plan.stops.map((x) => ({ lat: x.lat, lng: x.lng }))}
        punchIn={day.punchIn?.lat != null && day.punchIn.lng != null ? { lat: day.punchIn.lat, lng: day.punchIn.lng, at: day.punchIn.at } : null}
        punchOut={day.punchOut?.lat != null && day.punchOut.lng != null ? { lat: day.punchOut.lat, lng: day.punchOut.lng, at: day.punchOut.at } : null}
        otherVisits={day.otherVisits}
      />

      <VisitResponses visits={day.visits} />

      {plan.stops.length ? (
        <Card title="Planned route" note={`Their beats for this weekday (${plan.beats.join(", ")}), in walking order from where they punched in${plan.unplaced ? ` · ${plan.unplaced} without a location` : ""}`}>
          <ol className="grid gap-x-8 text-[13px] sm:grid-cols-2">
            {plan.stops.map((x, i) => (
              <li key={x.uid} className="flex items-baseline gap-2 border-b border-border/60 py-1.5">
                <span className="w-6 text-right tabular-nums text-foreground/50">{i + 1}.</span>
                <Link href={`/customers/firm/${x.uid}`} className="min-w-0 flex-1 truncate hover:underline">{x.name}</Link>
                <span className={cn("text-[12px]", x.visited ? "text-primary" : "text-foreground/50")}>{x.visited ? "Visited" : "Not visited"}</span>
              </li>
            ))}
          </ol>
        </Card>
      ) : null}
    </>
  );
}

const shortDay = (d: string) => new Date(`${d}T00:00:00+05:30`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

/**
 * What each outlet said on the day's visits, as the officer recorded it at check-out: the response (order taken, already
 * has stock, not interested...), the next order it expects, a remark and any complaint. The counts first, then visit by visit.
 */
function VisitResponses({ visits }: { visits: Awaited<ReturnType<typeof salesDay>>["visits"] }) {
  if (!visits.length) return null;
  const count = (o: string) => visits.filter((v) => v.outcome === o).length;
  const projected = visits.filter((v) => v.nextOrderOn || v.nextOrderValue);
  const projectedValue = projected.reduce((a, v) => a + (v.nextOrderValue ?? 0), 0);
  const complaints = visits.filter((v) => v.complaint).length;
  const open = visits.filter((v) => !v.outAt).length;
  const parts = [
    ...OUTCOMES.map((o) => [OUTCOME_LABEL[o], count(o)] as const).filter(([, n]) => n > 0),
    ...(open ? [["Still checked in", open] as const] : []),
  ];
  return (
    <Card title="Visit responses" note={parts.map(([l, n]) => `${l} ${n}`).join(" · ")}>
      <div className="grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-4">
        <Fact label="Visits" value={visits.length} />
        <Fact label="Orders taken" value={count("order")} note={visits.some((v) => v.value) ? inr(visits.reduce((a, v) => a + v.value, 0)) : undefined} />
        <Fact label="Next orders expected" value={projected.length} note={projectedValue ? `about ${inr(projectedValue)}` : undefined} />
        <Fact label="Complaints" value={complaints} />
      </div>
      <Table head={["Time", "Outlet", "Response", "Ordered", "Next order", "Remark", "Complaint"]} right={[3]}>
        {visits.map((v) => (
          <tr key={v.id}>
            <td className={`${td} whitespace-nowrap tabular-nums`}>{time(v.inAt)}</td>
            <td className={td}><Link href={`/customers/firm/${v.firm}`} className="hover:underline">{v.store}</Link></td>
            <td className={`${td} whitespace-nowrap`}>{v.outcome ? OUTCOME_LABEL[v.outcome] ?? v.outcome : v.outAt ? "" : "Checked in"}</td>
            <td className={tdNum}>{v.value ? inr(v.value) : ""}</td>
            <td className={`${td} whitespace-nowrap`}>{[v.nextOrderOn ? shortDay(v.nextOrderOn) : null, v.nextOrderValue ? inr(v.nextOrderValue) : null].filter(Boolean).join(", ")}</td>
            <td className={`${td} text-foreground/80`}>{v.notes ?? ""}</td>
            <td className={td}>{v.complaint ?? ""}</td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

// ---------------------------------------------------------------- target

/** This month's target against their distributors' orders, who placed them, retailer orders apart, the last 6 months. */
export async function TargetSection({ uid }: { uid: string }) {
  const month = monthStart(null);
  const months = await targetMonths(uid, 6);
  const now = months[months.length - 1];
  const a = now.achieved;
  return (
    <Card title={`Target · ${monthLabel(month)}`} action={<Link href={`/salesforce/targets?month=${month.slice(0, 7)}`} className="text-[13px] text-primary hover:underline">Set targets →</Link>}>
      <div className="grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-4">
        <Fact label="Target" value={now.target !== null ? inr(now.target) : "Not set"} />
        <Fact label="Achieved" value={inr(a.value)} note={`${s(a.orders, "distributor order")}`} />
        <Fact label="Remaining" value={now.target !== null ? inr(Math.max(0, now.target - a.value)) : ""} />
        <div className="self-center"><Progress value={a.value} target={now.target} /></div>
      </div>
      <div className="mt-4 space-y-1 text-[13px] text-foreground/75">
        <div>Placed by them: <span className="font-medium text-foreground">{inr(a.byOfficer)}</span> · placed by the distributor: <span className="font-medium text-foreground">{inr(a.byParty)}</span></div>
        <div>Retailer orders (sub-orders, not counted): <span className="font-medium text-foreground">{inr(a.retailValue)}</span>{a.retailOrders ? ` in ${s(a.retailOrders, "order")}` : ""}</div>
      </div>
      <Table head={["Month", "Target", "Achieved", "", "By them", "By the distributor", "Retailer orders"]} right={[1, 2, 4, 5, 6]}>
        {[...months].reverse().map((m) => (
          <tr key={m.month}>
            <td className={td}>{monthLabel(m.month)}</td>
            <td className={tdNum}>{m.target !== null ? inr(m.target) : ""}</td>
            <td className={tdNum}>{m.achieved.value ? inr(m.achieved.value) : ""}</td>
            <td className={td}>{m.target ? <Progress value={m.achieved.value} target={m.target} /> : null}</td>
            <td className={`${tdNum} text-foreground/70`}>{m.achieved.byOfficer ? inr(m.achieved.byOfficer) : ""}</td>
            <td className={`${tdNum} text-foreground/70`}>{m.achieved.byParty ? inr(m.achieved.byParty) : ""}</td>
            <td className={`${tdNum} text-foreground/70`}>{m.achieved.retailValue ? inr(m.achieved.retailValue) : ""}</td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

// ---------------------------------------------------------------- sales, every way

export const KIND_LABEL = { distributor: "Distributor orders", retailer: "Retailer orders", all: "All orders" } as const;

/** One cut of sales as a table with bars, and each row a link that drills in (a distributor -> its products ...). */
export async function SalesCut({ filter, group, href, drill, groups = GROUPS, labels = {} }: {
  filter: SalesFilter;
  group: Group;
  href: (patch: Record<string, string | null>) => string;
  /** the cuts offered (all by default) and any renamed (a chain calls its retailer cut "Store") */
  groups?: readonly Group[];
  labels?: Partial<Record<Group, string>>;
  /** the filter a row of this cut sets when clicked, and the cut to show next */
  drill?: Partial<Record<Group, { key: string; next: Group }>>;
}) {
  const r = await salesReport(filter, group);
  const max = Math.max(1, ...r.rows.map((x) => x.value));
  const d = drill?.[group];
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="text-[13px] text-foreground/70">
          <span className="text-[20px] font-semibold tracking-tight text-foreground tabular-nums">{inr(r.total.value)}</span>
          {" "}· {s(r.total.orders, "order")} · {Math.round(r.total.qty).toLocaleString("en-IN")} units
        </div>
        <nav className="flex flex-wrap gap-1.5">
          {groups.map((g) => (
            <Link key={g} href={href({ by: g })}
              className={cn("rounded-full border px-3 py-1 text-[13px]", g === group ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted")}>
              {labels[g] ?? GROUP_LABEL[g]}
            </Link>
          ))}
        </nav>
      </div>
      {r.rows.length ? (
        <Table head={[labels[group] ?? GROUP_LABEL[group], "Orders", "Units", "Value", "Share"]} right={[1, 2, 3]}>
          {r.rows.map((x) => (
            <tr key={x.key}>
              <td className={td}>
                {d && x.key !== "-" ? <Link href={href({ [d.key]: x.key, by: d.next })} className="hover:underline">{x.label}</Link> : x.label}
                {x.sub ? <span className="text-foreground/55"> · {x.sub}</span> : null}
              </td>
              <td className={tdNum}>{x.orders.toLocaleString("en-IN")}</td>
              <td className={tdNum}>{Math.round(x.qty).toLocaleString("en-IN")}</td>
              <td className={`${tdNum} font-medium`}>{inr(x.value)}</td>
              <td className={td}>
                <span className="inline-flex items-center gap-2">
                  <span className="h-1.5 w-28 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full bg-primary" style={{ width: `${(x.value / max) * 100}%` }} /></span>
                  <span className="w-10 text-[12px] tabular-nums text-foreground/60">{r.total.value ? `${Math.round((x.value / r.total.value) * 1000) / 10}%` : ""}</span>
                </span>
              </td>
            </tr>
          ))}
        </Table>
      ) : <Empty>No orders match.</Empty>}
    </>
  );
}
