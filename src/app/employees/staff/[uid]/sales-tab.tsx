import Link from "next/link";
import { Card, Empty, Table, td, tdNum } from "@/components/profile/parts";
import { Progress, inr, monthLabel } from "@/components/salesforce/parts";
import { SalesDayMap, STATE_COLOUR, STATE_LABEL, type DayPin } from "@/components/salesforce/SalesDayMap";
import { salesDay, salesMonth } from "@/lib/salesforce/profile";
import { monthStart, targetMonths } from "@/lib/salesforce/targets";

const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const PLACED = { officer: "Sales officer", party: "Party's own app", office: "Office" } as const;
const OUTCOME: Record<string, string> = { order: "Took an order", no_order: "No order", shop_closed: "Shop closed", follow_up: "Follow up" };

/**
 * A sales officer's profile, in the order the office reads it: their activity, their target, the day on a map (punch
 * in/out, route, every assigned distributor coloured by visit and order) and that day distributor by distributor.
 */
export async function SalesTab({ uid, base, date, retailers }: { uid: string; base: string; date: string | null; retailers: boolean }) {
  const month = monthStart(null);
  const [day, mon, months] = await Promise.all([salesDay(uid, date, retailers), salesMonth(uid), targetMonths(uid, 6)]);
  const now = months[months.length - 1];
  const target = now.target;
  const a = now.achieved;
  const lastSeen = day.points.length ? day.points[day.points.length - 1] : null;
  const visited = day.parties.filter((p) => p.visit).length;
  const ordered = day.parties.filter((p) => p.orders.length).length;
  const pins: DayPin[] = day.parties.filter((p) => p.lat !== null && p.lng !== null).map((p) => ({
    lat: p.lat!, lng: p.lng!, name: p.name, state: p.state,
    note: [STATE_LABEL[p.state], p.visit ? `in ${time(p.visit.inAt)}` : null, p.orders.length ? `${inr(p.orders.reduce((s, o) => s + o.value, 0))}` : null].filter(Boolean).join(" · "),
  }));
  const link = (patch: { date?: string | null; retailers?: boolean }) => {
    const q = new URLSearchParams({ tab: "sales" });
    const d = patch.date !== undefined ? patch.date : date;
    if (d) q.set("date", d);
    if (patch.retailers ?? retailers) q.set("retailers", "1");
    return `${base}?${q.toString()}`;
  };
  const shift = (by: number) => { const d = new Date(`${day.date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + by); return d.toISOString().slice(0, 10); };
  const fact = (label: string, value: React.ReactNode, note?: string) => (
    <div className="min-w-0">
      <div className="text-[12px] text-tertiary-foreground">{label}</div>
      <div className="mt-0.5 text-[18px] font-semibold tracking-tight text-foreground tabular-nums">{value}</div>
      {note ? <div className="text-[12px] text-tertiary-foreground">{note}</div> : null}
    </div>
  );

  return (
    <>
      <Card title="Activity">
        <div className="grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-4">
          {fact("Punched in", day.punchIn ? time(day.punchIn.at) : "Not yet", day.punchOut ? `out ${time(day.punchOut.at)}` : day.punchIn ? "day on" : undefined)}
          {fact("Last seen", lastSeen ? time(lastSeen.at) : "", lastSeen ? `${day.km} km today` : undefined)}
          {fact("Visits today", `${visited}`, `${day.parties.filter((p) => p.visit?.verified).length} on location · ${ordered} ordered`)}
          {fact("This month", `${mon.workingDays} day${mon.workingDays === 1 ? "" : "s"}`, `${mon.visits} visit${mon.visits === 1 ? "" : "s"} · ${mon.orders} order${mon.orders === 1 ? "" : "s"} booked`)}
        </div>
      </Card>

      <Card title={`Target · ${monthLabel(month)}`} action={<Link href={`/salesforce/targets?month=${month.slice(0, 7)}`} className="text-[13px] text-primary hover:underline">Set targets →</Link>}>
        <div className="grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-4">
          {fact("Target", target !== null ? inr(target) : "Not set")}
          {fact("Achieved", inr(a.value), `${a.orders} distributor orders`)}
          {fact("Remaining", target !== null ? inr(Math.max(0, target - a.value)) : "")}
          <div className="self-center"><Progress value={a.value} target={target} /></div>
        </div>
        <div className="mt-4 space-y-1 text-[13px] text-foreground/75">
          <div>Placed by them: <span className="font-medium text-foreground">{inr(a.byOfficer)}</span> · placed by the distributor: <span className="font-medium text-foreground">{inr(a.byParty)}</span></div>
          <div>Retailer orders (sub-orders, not counted): <span className="font-medium text-foreground">{inr(a.retailValue)}</span>{a.retailOrders ? ` in ${a.retailOrders} orders` : ""}</div>
        </div>
        <Table head={["Month", "Target", "Achieved", "", "Retailer orders"]} right={[1, 2, 4]}>
          {months.map((m) => (
            <tr key={m.month}>
              <td className={td}>{monthLabel(m.month)}</td>
              <td className={tdNum}>{m.target !== null ? inr(m.target) : ""}</td>
              <td className={tdNum}>{m.achieved.value ? inr(m.achieved.value) : ""}</td>
              <td className={td}>{m.target ? <Progress value={m.achieved.value} target={m.target} /> : null}</td>
              <td className={`${tdNum} text-foreground/70`}>{m.achieved.retailValue ? inr(m.achieved.retailValue) : ""}</td>
            </tr>
          ))}
        </Table>
      </Card>

      <Card title="The day on the map"
        note={`${new Date(`${day.date}T00:00:00+05:30`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })} · route, punch in/out and their ${retailers ? "distributors and retailers" : "distributors"}`}
        action={
          <span className="flex items-center gap-3 text-[13px]">
            <Link href={link({ date: shift(-1) })} className="hover:underline">← Day before</Link>
            {date ? <Link href={link({ date: null })} className="hover:underline">Today</Link> : null}
            <Link href={link({ date: shift(1) })} className="hover:underline">Next day →</Link>
            <Link href={link({ retailers: !retailers })} className="text-primary hover:underline">{retailers ? "Hide retailers" : "Show retailers"}</Link>
          </span>
        }>
        <div className="overflow-hidden rounded-lg border border-border">
          <SalesDayMap
            track={day.points.map((p) => ({ lat: p.lat, lng: p.lng }))}
            pins={pins}
            punchIn={day.punchIn?.lat != null && day.punchIn.lng != null ? { lat: day.punchIn.lat, lng: day.punchIn.lng, time: time(day.punchIn.at) } : null}
            punchOut={day.punchOut?.lat != null && day.punchOut.lng != null ? { lat: day.punchOut.lat, lng: day.punchOut.lng, time: time(day.punchOut.at) } : null}
          />
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-foreground/70">
          {(Object.keys(STATE_LABEL) as Array<keyof typeof STATE_LABEL>).map((k) => (
            <span key={k} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-full" style={{ background: STATE_COLOUR[k] }} />{STATE_LABEL[k]}</span>
          ))}
          {day.parties.length > pins.length ? <span>{day.parties.length - pins.length} without a map pin</span> : null}
        </div>
      </Card>

      <Card title={retailers ? "Distributors and retailers that day" : "Distributors that day"} note={`${day.parties.length} assigned to them · visited and ordered first`}>
        {day.parties.length ? (
          <Table head={["Party", "Visited", "Order", "Placed by", "Outcome"]} right={[2]}>
            {day.parties.map((p) => (
              <tr key={p.uid}>
                <td className={td}>
                  <span className="mr-2 inline-block size-2 rounded-full align-middle" style={{ background: STATE_COLOUR[p.state] }} />
                  <Link href={`/customers/firm/${p.uid}`} className="hover:underline">{p.name}</Link>
                  <span className="text-foreground/60">{[p.retail ? `retailer${p.parent ? ` of ${p.parent}` : ""}` : null, p.area].filter(Boolean).length ? ` · ${[p.retail ? `retailer${p.parent ? ` of ${p.parent}` : ""}` : null, p.area].filter(Boolean).join(" · ")}` : ""}</span>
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
