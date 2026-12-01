import Link from "next/link";
import { Card, Empty, Table, td, tdNum } from "@/components/profile/parts";
import { Progress, inr, monthLabel } from "@/components/salesforce/parts";
import { SalesDayMap, STATE_COLOUR, STATE_LABEL, type DayPin } from "@/components/salesforce/SalesDayMap";
import { plannedRoute, salesDay, salesMonth } from "@/lib/salesforce/profile";
import { GROUPS, GROUP_LABEL, salesReport, type Group, type SalesFilter } from "@/lib/salesforce/report";
import { monthStart, targetMonths } from "@/lib/salesforce/targets";
import { cn } from "@/lib/utils";

/**
 * The sales team's sections, each on its own: field activity (the day on the map, the planned route, outlet visits),
 * the target, and sales cut every way. Used by Salesforce > Field activity / Sales and by each person's profile.
 */

export const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const PLACED = { officer: "Sales officer", party: "Party's own app", office: "Office" } as const;
const OUTCOME: Record<string, string> = { order: "Took an order", no_order: "No order", shop_closed: "Shop closed", follow_up: "Follow up" };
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
 * One officer's day: activity figures, the map (route the phone recorded, punch in/out, the planned route through
 * their beats, every assigned distributor coloured by visit and order) and the outlets one by one.
 */
export async function OfficerDay({ uid, date, retailers, href }: {
  uid: string;
  /** null = today */
  date: string | null;
  retailers: boolean;
  href: (patch: { date?: string | null; retailers?: boolean }) => string;
}) {
  const day = await salesDay(uid, date, retailers);
  const [plan, mon] = await Promise.all([plannedRoute(uid, day.date), salesMonth(uid)]);
  const lastSeen = day.points.length ? day.points[day.points.length - 1] : null;
  const visited = day.parties.filter((p) => p.visit).length;
  const ordered = day.parties.filter((p) => p.orders.length).length;
  const pins: DayPin[] = day.parties.filter((p) => p.lat !== null && p.lng !== null).map((p) => ({
    lat: p.lat!, lng: p.lng!, name: p.name, state: p.state,
    note: [STATE_LABEL[p.state], p.visit ? `in ${time(p.visit.inAt)}` : null, p.orders.length ? inr(p.orders.reduce((a, o) => a + o.value, 0)) : null].filter(Boolean).join(" · "),
  }));
  const planVisited = plan.stops.filter((x) => x.visited).length;

  return (
    <>
      <Card title="Activity" note={longDay(day.date)}
        action={
          <span className="flex items-center gap-3 text-[13px]">
            <Link href={href({ date: shiftDay(day.date, -1) })} className="hover:underline">← Day before</Link>
            {date ? <Link href={href({ date: null })} className="hover:underline">Today</Link> : null}
            <Link href={href({ date: shiftDay(day.date, 1) })} className="hover:underline">Next day →</Link>
          </span>
        }>
        <div className="grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-4">
          <Fact label="Punched in" value={day.punchIn ? time(day.punchIn.at) : "Not punched in"} note={day.punchOut ? `out ${time(day.punchOut.at)}` : day.punchIn ? "day on" : undefined} />
          <Fact label="Last seen" value={lastSeen ? time(lastSeen.at) : ""} note={day.points.length ? `${day.km} km travelled` : undefined} />
          <Fact label="Outlet visits" value={String(visited)} note={`${day.parties.filter((p) => p.visit?.verified).length} on location · ${ordered} ordered`} />
          <Fact label="This month" value={s(mon.workingDays, "day")} note={`${s(mon.visits, "visit")} · ${s(mon.orders, "order")} booked`} />
        </div>
      </Card>

      <Card title="The day on the map"
        note={plan.beats.length
          ? `Planned route: ${plan.beats.join(", ")} · ${s(plan.stops.length, "stop")}, ${planVisited} visited${plan.unplaced ? ` · ${plan.unplaced} without a location` : ""}`
          : "No beat is set for this day, so there is no planned route"}
        action={<Link href={href({ retailers: !retailers })} className="text-[13px] text-primary hover:underline">{retailers ? "Hide retailers" : "Show retailers"}</Link>}>
        <div className="overflow-hidden rounded-lg border border-border">
          <SalesDayMap
            track={day.points.map((p) => ({ lat: p.lat, lng: p.lng }))}
            pins={pins}
            planned={plan.stops.map((x) => ({ lat: x.lat, lng: x.lng }))}
            punchIn={day.punchIn?.lat != null && day.punchIn.lng != null ? { lat: day.punchIn.lat, lng: day.punchIn.lng, time: time(day.punchIn.at) } : null}
            punchOut={day.punchOut?.lat != null && day.punchOut.lng != null ? { lat: day.punchOut.lat, lng: day.punchOut.lng, time: time(day.punchOut.at) } : null}
          />
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-foreground/70">
          <span>Solid line: where the phone went · dashed: the planned route</span>
          {(Object.keys(STATE_LABEL) as Array<keyof typeof STATE_LABEL>).map((k) => (
            <span key={k} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-full" style={{ background: STATE_COLOUR[k] }} />{STATE_LABEL[k]}</span>
          ))}
          {day.parties.length > pins.length ? <span>{day.parties.length - pins.length} without a map pin</span> : null}
        </div>
      </Card>

      {plan.stops.length ? (
        <Card title="Planned route" note="Their beats for this weekday, in walking order (nearest next from where they punched in)">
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

      <Card title={retailers ? "Outlets that day: distributors and retailers" : "Outlets that day: distributors"} note={`${day.parties.length} assigned · visited and ordered first`}>
        {day.parties.length ? (
          <Table head={["Outlet", "Visited", "Order", "Placed by", "Outcome"]} right={[2]}>
            {day.parties.map((p) => (
              <tr key={p.uid}>
                <td className={td}>
                  <span className="mr-2 inline-block size-2 rounded-full align-middle" style={{ background: STATE_COLOUR[p.state] }} />
                  <Link href={`/customers/firm/${p.uid}`} className="hover:underline">{p.name}</Link>
                  <span className="text-foreground/60">{[p.retail ? `retailer${p.parent ? ` of ${p.parent}` : ""}` : null, p.area].filter(Boolean).map((x) => ` · ${x}`).join("")}</span>
                </td>
                <td className={`${td} whitespace-nowrap`}>
                  {p.visit ? <>{time(p.visit.inAt)}<span className="text-foreground/60">{p.visit.verified ? " · on location" : p.visit.distanceM !== null ? ` · ${p.visit.distanceM} m away` : " · not verified"}</span></> : <span className="text-foreground/60">Not visited</span>}
                </td>
                <td className={tdNum}>
                  {p.orders.map((o) => (
                    <div key={o.uid}><Link href={`/app-orders/${p.retail ? "retailers" : "distributors"}/${o.uid}`} className="hover:underline">{o.orderId ? `#${o.orderId}` : "Order"}</Link> · {inr(o.value)}</div>
                  ))}
                </td>
                <td className={`${td} text-foreground/75`}>{[...new Set(p.orders.map((o) => (o.placedBy === "officer" && o.by ? `${PLACED.officer} (${o.by})` : PLACED[o.placedBy])))].join(", ")}</td>
                <td className={`${td} text-foreground/75`}>{p.visit?.outcome ? OUTCOME[p.visit.outcome] ?? p.visit.outcome : ""}</td>
              </tr>
            ))}
          </Table>
        ) : <Empty>No customers are assigned to them yet. Set the sales officer on a customer in the Customer Master.</Empty>}
        {day.otherVisits.length ? (
          <p className="mt-3 text-[13px] text-foreground/70">Also visited (not their customers): {day.otherVisits.map((v) => `${v.name} at ${time(v.inAt)}${v.verified ? "" : " (not verified)"}`).join(", ")}</p>
        ) : null}
      </Card>
    </>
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
