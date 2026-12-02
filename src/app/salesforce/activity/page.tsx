import Link from "next/link";
import { MapPinned } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Designation, inr } from "@/components/salesforce/parts";
import { OfficerDay, longDay, shiftDay, time } from "@/components/salesforce/sections";
import { TeamMap } from "@/components/salesforce/TeamMap";
import { one } from "@/lib/db";
import { teamDay } from "@/lib/salesforce/profile";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

/**
 * Salesforce > Field activity: the sales team's day on its own page. Everyone at once (who started, where they are, outlet
 * visits on location, distributors covered, orders booked) on a map and in a table; pick a person for their day in full:
 * the route the phone recorded, the planned route through their beats, and every outlet visited or missed.
 */
export default async function FieldActivityPage({ searchParams }: { searchParams: Promise<{ date?: string; officer?: string; retailers?: string }> }) {
  const sp = await searchParams;
  const today = (await one<{ d: string }>(`select (now() at time zone 'Asia/Kolkata')::date::text as d`))!.d;
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : today;
  const officer = sp.officer && /^[0-9a-f-]{36}$/i.test(sp.officer) ? sp.officer : null;
  const retailers = sp.retailers === "1";
  const team = await teamDay(date);
  const picked = officer ? team.find((t) => t.uid === officer) ?? null : null;
  const link = (patch: { date?: string | null; officer?: string | null; retailers?: boolean }) => {
    const q = new URLSearchParams();
    const d = patch.date !== undefined ? patch.date : date === today ? null : date;
    if (d && d !== today) q.set("date", d);
    const o = patch.officer !== undefined ? patch.officer : officer;
    if (o) q.set("officer", o);
    if (patch.retailers ?? retailers) q.set("retailers", "1");
    const s = q.toString();
    return `/salesforce/activity${s ? `?${s}` : ""}`;
  };
  const started = team.filter((t) => t.dayStarted).length;
  const onField = team.filter((t) => t.dayStarted && !t.dayEnded).length;
  const visits = team.reduce((a, t) => a + t.visits, 0);
  const verified = team.reduce((a, t) => a + t.verified, 0);
  const orders = team.reduce((a, t) => a + t.orders, 0);
  const value = team.reduce((a, t) => a + t.value, 0);
  const pins = team.flatMap((t) => {
    const at = t.last ?? t.start;
    return at ? [{ name: t.name, lat: at.lat, lng: at.lng, note: t.last ? `last seen ${time(t.last.at)}` : "punched in here" }] : [];
  });
  const th = "px-3 py-2 text-left text-[12px] font-medium text-tertiary-foreground";
  const td = "px-3 py-2.5 align-top";

  return (
    <div className={`flex flex-1 flex-col bg-background ${picked ? "p-2 md:p-3" : "p-4 md:p-6"}`}>
      <div className="w-full space-y-5">
        {/* a person's day is map first: their name, date and figures float on the map, nothing above it */}
        {!picked ? (
          <>
          <PageHeader icon={MapPinned} title="Field activity"
            subtitle="Where the sales team went: punch in and out, outlet visits on location, the planned route through their beats, and what was ordered." />

          <div className="flex flex-wrap items-center gap-3 text-[13px]">
            <Link href={link({ date: shiftDay(date, -1) })} className="hover:underline">← Day before</Link>
            <span className="text-[15px] font-medium text-foreground">{longDay(date)}</span>
            {date !== today ? <Link href={link({ date: null })} className="hover:underline">Today</Link> : null}
            {date < today ? <Link href={link({ date: shiftDay(date, 1) })} className="hover:underline">Next day →</Link> : null}
            <form action="/salesforce/activity" className="ml-auto flex items-center gap-2">
              <input type="date" name="date" defaultValue={date} max={today} className="h-8 rounded-md border border-border bg-background px-2" />
              <select name="officer" defaultValue={officer ?? ""} className="h-8 max-w-56 rounded-md border border-border bg-background px-2">
                <option value="">Everyone</option>
                {team.map((t) => <option key={t.uid} value={t.uid}>{t.name}</option>)}
              </select>
              <button className="h-8 rounded-md border border-border px-3 hover:bg-muted">Show</button>
            </form>
          </div>
          </>
        ) : null}

        {picked ? (
          <>
            <OfficerDay uid={picked.uid} date={date === today ? null : date} retailers={retailers}
              href={(p) => link({ date: p.date === undefined ? undefined : p.date, retailers: p.retailers })}
              who={
                <div className="space-y-0.5">
                  <Link href={link({ officer: null })} className="text-[12px] text-foreground/60 hover:underline">← Field activity · everyone</Link>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/employees/staff/${picked.uid}`} className="text-[16px] font-semibold text-foreground hover:underline">{picked.name}</Link>
                    <Designation>{picked.designation}</Designation>
                  </div>
                  {picked.manager ? <div className="text-[12px] text-foreground/60">reports to {picked.manager}</div> : null}
                </div>
              } />
          </>
        ) : (
          <>
            <dl className="grid grid-cols-2 border-y border-border sm:grid-cols-3 lg:grid-cols-5">
              {[
                ["Started their day", `${started} of ${team.length}`],
                ["On the field now", String(onField)],
                ["Outlet visits", `${visits}`, `${verified} on location`],
                ["Orders booked", String(orders), inr(value)],
                ["Not started", String(team.length - started)],
              ].map(([l, v, n], i) => (
                <div key={l} className={cn("min-w-0 py-4 pr-4", i > 0 && "lg:border-l lg:border-border lg:pl-5")}>
                  <dt className="text-[12px] text-tertiary-foreground">{l}</dt>
                  <dd className="mt-1 text-[20px] font-semibold tracking-tight text-foreground tabular-nums">{v}</dd>
                  {n ? <dd className="text-[12px] text-tertiary-foreground">{n}</dd> : null}
                </div>
              ))}
            </dl>

            <section>
              <h2 className="mb-2 text-[14px] font-medium text-foreground">Where they are</h2>
              <div className="overflow-hidden rounded-lg border border-border"><TeamMap pins={pins} /></div>
              <p className="mt-1.5 text-[12px] text-foreground/60">{pins.length} of {team.length} shown: last position that day, or where they punched in.</p>
            </section>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] border-collapse text-[14px]">
                <thead className="border-b border-border">
                  <tr>
                    <th className={th}>Person</th>
                    <th className={th}>Day</th>
                    <th className={cn(th, "text-right")}>Outlet visits</th>
                    <th className={cn(th, "text-right")}>Distributors covered</th>
                    <th className={cn(th, "text-right")}>Orders booked</th>
                    <th className={th}>Last seen</th>
                  </tr>
                </thead>
                <tbody>
                  {team.map((t) => (
                    <tr key={t.uid} className="border-b border-border/60">
                      <td className={td}>
                        <Link href={link({ officer: t.uid })} className="font-medium text-foreground hover:underline">{t.name}</Link>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5"><Designation>{t.designation}</Designation>{t.manager ? <span className="text-[12px] text-foreground/60">under {t.manager}</span> : null}</div>
                      </td>
                      <td className={cn(td, "text-[13px]")}>
                        {t.dayStarted ? <>In {time(t.dayStarted)}{t.dayEnded ? ` · out ${time(t.dayEnded)}` : <span className="text-primary"> · on the field</span>}</> : <span className="text-foreground/60">Not started</span>}
                      </td>
                      <td className={cn(td, "text-right tabular-nums")}>{t.visits ? <>{t.visits}<div className="text-[12px] text-foreground/60">{t.verified} on location</div></> : ""}</td>
                      <td className={cn(td, "text-right tabular-nums")}>{t.distributors ? `${t.distributorsVisited} of ${t.distributors}` : ""}</td>
                      <td className={cn(td, "text-right tabular-nums")}>{t.orders ? <>{t.orders}<div className="text-[12px] text-foreground/60">{inr(t.value)}</div></> : ""}</td>
                      <td className={cn(td, "text-[13px] text-foreground/70")}>{t.last ? time(t.last.at) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!team.length ? <p className="py-10 text-center text-[14px] text-foreground/70">Nobody is in the sales team yet.</p> : null}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
