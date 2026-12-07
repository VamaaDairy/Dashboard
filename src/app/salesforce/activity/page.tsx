import Link from "next/link";
import { MapPinned } from "lucide-react";
import { Designation, inr } from "@/components/salesforce/parts";
import { OfficerDay, longDay, shiftDay } from "@/components/salesforce/sections";
import { TeamActivity, type TeamPerson } from "@/components/salesforce/TeamActivity";
import { one } from "@/lib/db";
import { teamDay, teamOutlets, teamTracks } from "@/lib/salesforce/profile";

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
  const [team, tracks, assigned] = await Promise.all([teamDay(date), teamTracks(date), teamOutlets()]);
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
  const people: TeamPerson[] = team.map((t) => ({ ...t, path: tracks[t.uid]?.path ?? [], km: tracks[t.uid]?.km ?? 0, stops: tracks[t.uid]?.visits ?? [], outlets: assigned[t.uid] ?? [] }));
  const dayHref = Object.fromEntries(team.map((t) => [t.uid, link({ officer: t.uid })]));
  const fig = (l: string, v: string, n?: string) => (
    <div key={l} className="min-w-0">
      <div className="text-[11px] text-tertiary-foreground">{l}</div>
      <div className="text-[15px] font-semibold leading-tight tabular-nums text-foreground">{v}</div>
      {n ? <div className="truncate text-[11px] text-tertiary-foreground">{n}</div> : null}
    </div>
  );

  return (
    <div className="flex flex-1 flex-col bg-background p-2 md:p-3">
      <div className="w-full space-y-5">
        {picked ? (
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
        ) : (
          /* everyone's day is map first too: the map fills the page, the team and the day's figures in a panel beside it */
          <TeamActivity people={people} dayHref={dayHref}
            title={<div className="flex items-center gap-2 text-[14px]"><MapPinned className="size-4 text-muted-foreground" /><span className="font-semibold text-foreground">Field activity</span></div>}
            header={
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
                <Link href={link({ date: shiftDay(date, -1) })} className="rounded px-1.5 py-0.5 hover:bg-muted" aria-label="Day before">←</Link>
                <span className="font-medium text-foreground">{longDay(date)}</span>
                {date < today ? <Link href={link({ date: shiftDay(date, 1) })} className="rounded px-1.5 py-0.5 hover:bg-muted" aria-label="Next day">→</Link> : null}
                {date !== today ? <Link href={link({ date: null })} className="text-primary hover:underline">Today</Link> : null}
                <form action="/salesforce/activity" className="ml-auto">
                  <input type="date" name="date" defaultValue={date} max={today} aria-label="Pick a day" className="h-7 rounded-md border border-border bg-background px-1.5 text-[12px]" />
                  <button className="sr-only">Show</button>
                </form>
              </div>
              <div className="grid grid-cols-4 gap-3">
                {fig("Started", `${started}/${team.length}`, `${onField} on the field`)}
                {fig("Visits", String(visits), `${verified} on location`)}
                {fig("Orders", String(orders), inr(value))}
                {fig("Not started", String(team.length - started))}
              </div>
            </div>
          } />
        )}
      </div>
    </div>
  );
}
