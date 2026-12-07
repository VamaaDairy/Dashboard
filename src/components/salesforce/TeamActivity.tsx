"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ChevronRight, Search, X } from "lucide-react";
import { DispatchMap, type MapLine, type MapPin } from "@/components/shop/DispatchMap";
import { GREY, ROUTE_COLOURS } from "@/components/shop/route-colors";
import { KINDS, KIND_LABEL, TYPE_COLOUR, type Kind } from "./SalesDayMap";
import { SideMapBox } from "./SideMapBox";
import type { LngLat } from "@/lib/shop/track";
import { cn } from "@/lib/utils";

/** One person of the sales team on the day, with what the map draws for them. */
export interface TeamPerson {
  uid: string;
  name: string;
  designation: string | null;
  manager: string | null;
  dayStarted: string | null;
  dayEnded: string | null;
  start: { lat: number; lng: number } | null;
  last: { lat: number; lng: number; at: string } | null;
  visits: number;
  verified: number;
  distributorsVisited: number;
  distributors: number;
  orders: number;
  value: number;
  path: Array<[number, number]>;
  km: number;
  stops: Array<{ firm: string; name: string; lat: number; lng: number; at: string; verified: boolean; outcome: string | null }>;
  /** their assigned customers with a map pin: [firm uid, name, kind, lat, lng] */
  outlets: Array<[string, string, Kind, number, number]>;
}

const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const OUTCOME: Record<string, string> = { order: "took an order", no_order: "no order", shop_closed: "shop closed", follow_up: "follow up" };
type Show = "all" | "field" | "idle";

/**
 * The sales team's day on one map that fills the screen, with nothing written on it: each person in their own colour -
 * the route their phone recorded, their outlet visits and where they are now (names on a tap). The team is listed in
 * a panel beside the map; picking a person brings their route forward (the others fade), puts every customer assigned
 * to them on the map (distributors, retailers... each kind its colour) and links to their full day.
 */
export function TeamActivity({ people, title, header, dayHref }: {
  people: TeamPerson[];
  /** the panel's top row, beside the full screen button */
  title: React.ReactNode;
  /** the date line and figures, at the top of the panel (server-rendered) */
  header: React.ReactNode;
  /** the link to one person's full day */
  dayHref: Record<string, string>;
}) {
  const [sel, setSel] = useState<string | null>(null);
  const [show, setShow] = useState<Show>("all");
  const [q, setQ] = useState("");
  const [focus, setFocus] = useState<{ key: string; points: LngLat[] } | null>(null);
  const colour = useMemo(() => new Map(people.map((p, i) => [p.uid, ROUTE_COLOURS[i % ROUTE_COLOURS.length]])), [people]);
  const needle = q.trim().toLowerCase();
  const listed = people.filter((p) =>
    (show === "all" || (show === "field" ? !!p.dayStarted : !p.dayStarted)) && (!needle || `${p.name} ${p.designation ?? ""} ${p.manager ?? ""}`.toLowerCase().includes(needle)));
  const at = (p: TeamPerson) => p.last ?? p.start;

  const lines: MapLine[] = useMemo(() => people.filter((p) => p.path.length > 1).map((p) => ({
    id: p.uid, paths: [p.path], color: colour.get(p.uid)!, width: sel === p.uid ? 5 : 3.5, opacity: sel && sel !== p.uid ? 0.25 : 0.9,
  })).sort((a, b) => Number(a.id === sel) - Number(b.id === sel)), [people, colour, sel]);

  const pins: MapPin[] = useMemo(() => {
    const out: MapPin[] = [];
    for (const p of people) {
      const c = colour.get(p.uid)!;
      const dim = !!sel && sel !== p.uid;
      // the person picked: every customer assigned to them, in its kind's colour (a visited one is under its visit circle)
      if (sel === p.uid) for (const [firm, name, kind, lat, lng] of p.outlets) {
        const seen = p.stops.find((v) => v.firm === firm);
        if (!seen) out.push({ id: `${p.uid}-o${firm}`, lat, lng, kind: "dot", color: TYPE_COLOUR[kind], popup: `${name} · ${KIND_LABEL[kind]} · not visited` });
      }
      // visits: circles in their colour (hollow when not on location), only for the person picked or when nobody is
      if (!sel || sel === p.uid) p.stops.forEach((v, i) => out.push({
        id: `${p.uid}-v${i}`, lat: v.lat, lng: v.lng, kind: "num", label: "", color: c, hollow: !v.verified, dim, top: true,
        popup: `${p.name} · visit ${i + 1}: ${v.name}\n${time(v.at)}${v.verified ? " · on location" : " · not on location"}${v.outcome ? ` · ${OUTCOME[v.outcome] ?? v.outcome}` : ""}`,
      }));
      const here = at(p);
      if (here) out.push({
        id: p.uid, lat: here.lat, lng: here.lng, kind: "pin", top: true, dim, color: p.dayEnded ? GREY : c,
        popup: `${p.name}${p.designation ? ` · ${p.designation}` : ""}\n${p.last ? `last seen ${time(p.last.at)}` : "punched in here"}${p.dayEnded ? ` · day ended ${time(p.dayEnded)}` : ""}`,
      });
    }
    return out;
  }, [people, colour, sel]);

  const pick = (uid: string | null) => {
    setSel(uid);
    const p = uid ? people.find((x) => x.uid === uid) : null;
    if (!p) return;
    const pts: LngLat[] = [...p.path, ...p.stops.map((v) => [v.lng, v.lat] as LngLat), ...p.outlets.map((o) => [o[4], o[3]] as LngLat)];
    const here = at(p);
    if (here) pts.push([here.lng, here.lat]);
    if (pts.length) setFocus({ key: `${uid}-${Date.now()}`, points: pts });
  };
  const chosen = sel ? people.find((p) => p.uid === sel) ?? null : null;
  const kinds = chosen ? KINDS.map((k) => [k, chosen.outlets.filter((o) => o[2] === k).length] as const).filter(([, n]) => n > 0) : [];
  const counts = { all: people.length, field: people.filter((p) => p.dayStarted).length, idle: people.filter((p) => !p.dayStarted).length };

  return (
    <SideMapBox title={title} map={
      <DispatchMap lines={lines} pins={pins} focus={focus}
        onPin={(id) => { const uid = id.split(/-[vo]/)[0]; if (people.some((x) => x.uid === uid)) pick(uid); }}
        onLine={(id) => pick(id)} />
    }>
          <div className="border-b border-border px-4 py-3">{header}</div>
          {chosen ? (
            <div className="space-y-1.5 border-b border-border bg-muted/40 px-4 py-2.5 text-[12px]">
              <div className="flex items-center gap-2 text-[13px]">
                <i className="size-2.5 shrink-0 rounded-full" style={{ background: colour.get(chosen.uid) }} />
                <span className="truncate font-medium text-foreground">{chosen.name}</span>
                <button type="button" onClick={() => pick(null)} className="ml-auto inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"><X className="size-3.5" />Everyone</button>
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
                <span className="inline-flex items-center gap-1.5"><i className="size-2.5 rounded-full" style={{ background: colour.get(chosen.uid) }} />Visited (hollow: off location)</span>
                {kinds.map(([k, n]) => <span key={k} className="inline-flex items-center gap-1.5"><i className="size-2.5 rounded-full" style={{ background: TYPE_COLOUR[k] }} />{KIND_LABEL[k]} {n}</span>)}
                {!chosen.outlets.length ? <span>No assigned customers with a map pin</span> : null}
              </div>
            </div>
          ) : null}
          <div className="space-y-2 border-b border-border px-4 py-2.5">
            <div className="flex items-center gap-4 text-[13px]" role="tablist">
              {([["all", "Everyone"], ["field", "Started"], ["idle", "Not started"]] as const).map(([k, l]) => (
                <button key={k} type="button" role="tab" aria-selected={show === k} onClick={() => setShow(k)}
                  className={cn(show === k ? "font-semibold text-foreground" : "text-foreground/60 hover:text-foreground")}>
                  {l} <span className="tabular-nums text-muted-foreground">{counts[k]}</span>
                </button>
              ))}
            </div>
            <label className="flex h-8 items-center gap-2 rounded-md border border-input px-2 text-[13px]">
              <Search className="size-3.5 text-muted-foreground" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a person" className="min-w-0 flex-1 bg-transparent outline-none" />
            </label>
          </div>
          <ul className="divide-y divide-border">
            {listed.map((p) => (
              <li key={p.uid} className={cn(sel === p.uid && "bg-muted/60")}>
                <div className="flex items-start gap-3 px-4 py-2.5">
                  <button type="button" onClick={() => pick(sel === p.uid ? null : p.uid)} className="flex min-w-0 flex-1 items-start gap-3 text-left" title="Show on the map">
                    <i className="mt-1.5 size-2.5 shrink-0 rounded-full" style={{ background: p.dayStarted ? colour.get(p.uid) : "transparent", boxShadow: `inset 0 0 0 1.5px ${colour.get(p.uid)}` }} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium text-foreground">{p.name}</span>
                      <span className="block truncate text-[12px] text-muted-foreground">{[p.designation, p.manager ? `under ${p.manager}` : null].filter(Boolean).join(" · ")}</span>
                      <span className="mt-1 block text-[12px] text-foreground/80">
                        {p.dayStarted ? <>In {time(p.dayStarted)}{p.dayEnded ? ` · out ${time(p.dayEnded)}` : " · on the field"}</> : <span className="text-muted-foreground">Not started</span>}
                        {p.last ? ` · seen ${time(p.last.at)}` : ""}
                      </span>
                      {p.dayStarted ? (
                        <span className="mt-0.5 block text-[12px] tabular-nums text-muted-foreground">
                          {[p.km ? `${p.km} km` : null, `${p.visits} visit${p.visits === 1 ? "" : "s"} (${p.verified} on location)`,
                            p.distributors ? `${p.distributorsVisited}/${p.distributors} distributors` : null,
                            p.orders ? `${p.orders} order${p.orders === 1 ? "" : "s"} ${inr(p.value)}` : null].filter(Boolean).join(" · ")}
                        </span>
                      ) : null}
                    </span>
                  </button>
                  <Link href={dayHref[p.uid]} title="Their day in full" aria-label={`${p.name}'s day in full`}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"><ChevronRight className="size-4" /></Link>
                </div>
                {sel === p.uid && p.stops.length ? (
                  <ol className="space-y-1 px-4 pb-3 pl-[2.6rem] text-[12px]">
                    {p.stops.map((v, i) => (
                      <li key={i}>
                        <button type="button" onClick={() => setFocus({ key: `${p.uid}-${i}-${Date.now()}`, points: [[v.lng, v.lat]] })} className="flex w-full items-baseline gap-2 text-left hover:opacity-80">
                          <span className="w-4 shrink-0 text-right tabular-nums text-muted-foreground">{i + 1}.</span>
                          <span className="min-w-0 flex-1 truncate text-foreground">{v.name}</span>
                          <span className="shrink-0 tabular-nums text-muted-foreground">{time(v.at)}{v.verified ? "" : " · off location"}</span>
                        </button>
                      </li>
                    ))}
                  </ol>
                ) : null}
              </li>
            ))}
            {!listed.length ? <li className="px-4 py-8 text-center text-[13px] text-muted-foreground">{people.length ? "Nobody here." : "Nobody is in the sales team yet."}</li> : null}
          </ul>
    </SideMapBox>
  );
}
