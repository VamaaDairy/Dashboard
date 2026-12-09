"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Search } from "lucide-react";
import { RouteMap } from "@/components/shop/RouteMap";
import { type MapMarker } from "@/components/shop/route-colors";
import type { LngLat } from "@/lib/shop/track";
import { OUTCOME_LABEL, type VisitResponse } from "@/lib/salesforce/outcomes";
import { cn } from "@/lib/utils";
import { KINDS, KIND_LABEL, STATE_COLOUR, STATE_LABEL, TYPE_COLOUR, type Kind } from "./SalesDayMap";
import { SideMapBox } from "./SideMapBox";

const ONE: Record<Kind, string> = { distributor: "distributor", retailer: "retailer", parlour: "PT / parlour", institution: "institution", mfs: "MFS store", other: "customer" };
const PLACED = { officer: "Sales officer", party: "Party's own app", office: "Office" } as const;
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const shortDay = (d: string) => new Date(`${d}T00:00:00+05:30`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const PIN = "M20 50C20 50 3 31 3 19a17 17 0 0 1 34 0c0 12-17 31-17 31z";

/** One customer assigned to the officer: where it is, what kind, and that day's visit and orders. */
export interface Outlet {
  uid: string;
  name: string;
  kind: Kind;
  retail: boolean;
  parent: string | null;
  area: string | null;
  lat: number | null;
  lng: number | null;
  state: keyof typeof STATE_COLOUR;
  visit: ({ inAt: string; verified: boolean; distanceM: number | null } & VisitResponse) | null;
  orders: Array<{ uid: string; orderId: number | null; value: number; placedBy: keyof typeof PLACED; by: string | null }>;
}

/**
 * A sales officer's day, map first: the map takes all the room, with nothing written or drawn over it - every customer
 * assigned to them (distributors, retailers, parlours...) as a pin, the route the phone recorded, the planned route and
 * where they punched in and out; names on a tap. Beside it, a panel: who and when, which kinds to show, the colours,
 * and a search across their customers with each one's visit and orders. The search and kind switches narrow the map
 * and the list together.
 */
export function OfficerMapView({ title, info, outlets, track, planned = [], punchIn, punchOut, otherVisits = [] }: {
  /** who, in the panel's top row beside the full screen button (server-rendered) */
  title?: React.ReactNode;
  /** the day and its figures, at the top of the panel (server-rendered) */
  info?: React.ReactNode;
  outlets: Outlet[];
  track: Array<{ lat: number; lng: number }>;
  /** the route they should walk, drawn dashed */
  planned?: Array<{ lat: number; lng: number }>;
  punchIn: { lat: number; lng: number; at: string } | null;
  punchOut: { lat: number; lng: number; at: string } | null;
  otherVisits?: Array<{ name: string; inAt: string; verified: boolean }>;
}) {
  const [hidden, setHidden] = useState<Set<Kind>>(new Set());
  const [by, setBy] = useState<"type" | "visit">("type");
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const counts = useMemo(() => KINDS.map((k) => [k, outlets.filter((p) => p.kind === k).length] as const).filter(([, n]) => n > 0), [outlets]);
  const shown = useMemo(
    () => outlets.filter((p) => !hidden.has(p.kind) && (!needle || `${p.name} ${p.area ?? ""} ${p.parent ?? ""} ${ONE[p.kind]}`.toLowerCase().includes(needle))),
    [outlets, hidden, needle],
  );
  const path = useMemo<LngLat[][]>(() => (track.length ? [track.map((p) => [p.lng, p.lat] as LngLat)] : []), [track]);
  const plan = useMemo<LngLat[] | null>(() => (planned.length > 1 ? planned.map((p) => [p.lng, p.lat] as LngLat) : null), [planned]);
  const markers = useMemo<MapMarker[]>(() => [
    ...shown.filter((p) => p.lat !== null && p.lng !== null).map((p) => ({
      lat: p.lat!, lng: p.lng!,
      color: by === "type" ? TYPE_COLOUR[p.kind] : STATE_COLOUR[p.state],
      // nothing written on the map: the name and the day's visit on a tap
      label: "",
      popup: `${p.name} (${ONE[p.kind]}) · ${STATE_LABEL[p.state]}${p.visit ? ` · in ${time(p.visit.inAt)}` : ""}${p.orders.length ? ` · ${inr(p.orders.reduce((a, o) => a + o.value, 0))}` : ""}`,
      shape: "place" as const,
    })),
    ...(punchIn ? [{ lat: punchIn.lat, lng: punchIn.lng, color: "#111827", label: "", popup: `Punched in at ${time(punchIn.at)}` }] : []),
    ...(punchOut ? [{ lat: punchOut.lat, lng: punchOut.lng, color: "#111827", label: "", popup: `Punched out at ${time(punchOut.at)}` }] : []),
  ], [shown, by, punchIn, punchOut]);

  const chip = (on: boolean) => cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px]", on ? "border-foreground/25 bg-background text-foreground" : "border-border bg-muted/60 text-foreground/45 line-through");
  const seg = (on: boolean) => cn("px-2.5 py-1 text-[12px]", on ? "bg-primary text-primary-foreground" : "text-foreground/70 hover:bg-muted");
  const placed = outlets.filter((p) => p.lat !== null).length;
  const pinOf = (p: Outlet) => (by === "type" ? TYPE_COLOUR[p.kind] : STATE_COLOUR[p.state]);

  return (
    <SideMapBox title={title} width="sm:w-[440px]" map={<RouteMap track={path} planned={plan} markers={markers} height="100%" plain />}>
      {info ? <div className="border-b border-border px-4 py-3">{info}</div> : null}

      <div className="space-y-2 border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {counts.map(([k, n]) => (
            <button key={k} type="button" aria-pressed={!hidden.has(k)} className={chip(!hidden.has(k))}
              onClick={() => setHidden((h) => { const x = new Set(h); if (x.has(k)) x.delete(k); else x.add(k); return x; })}>
              <svg width="11" height="14" viewBox="0 0 40 52" aria-hidden="true"><path d={PIN} fill={TYPE_COLOUR[k]} /></svg>
              {KIND_LABEL[k]} {n}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11.5px] text-foreground/70">
          <span className="inline-flex overflow-hidden rounded-full border border-border">
            <button type="button" className={seg(by === "type")} onClick={() => setBy("type")}>By kind</button>
            <button type="button" className={seg(by === "visit")} onClick={() => setBy("visit")}>By visits</button>
          </span>
          {by === "visit"
            ? (Object.keys(STATE_LABEL) as Array<keyof typeof STATE_LABEL>).map((k) => (
                <span key={k} className="inline-flex items-center gap-1"><span className="size-2.5 rounded-full" style={{ background: STATE_COLOUR[k] }} />{STATE_LABEL[k]}</span>
              ))
            : <span>Solid line: where the phone went · dashed: planned route · dark dots: punched in and out</span>}
          {outlets.length > placed ? <span>{outlets.length - placed} without a map pin</span> : null}
        </div>
        <label className="relative block">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-foreground/40" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search their customers: name, area, distributor" aria-label="Search their customers"
            className="h-8 w-full rounded-md border border-input bg-background pr-3 pl-8 text-[13px]" />
        </label>
        <div className="text-[12px] text-foreground/60">{shown.length} of {outlets.length} customers · visited and ordered first</div>
      </div>

      {shown.length ? (
        <ul className="divide-y divide-border text-[13px]">
          {shown.map((p) => (
            <li key={p.uid} className="px-4 py-2">
              <div className="flex items-baseline gap-1.5">
                <svg className="shrink-0 self-center" width="10" height="13" viewBox="0 0 40 52" aria-hidden="true"><path d={PIN} fill={pinOf(p)} /></svg>
                <Link href={`/customers/firm/${p.uid}`} className="min-w-0 flex-1 truncate font-medium text-foreground hover:underline">{p.name}</Link>
                {p.orders.length ? <span className="shrink-0 tabular-nums text-foreground">{inr(p.orders.reduce((a, o) => a + o.value, 0))}</span> : null}
              </div>
              <div className="truncate pl-4 text-[12px] text-foreground/55">{[p.retail ? `retailer${p.parent ? ` of ${p.parent}` : ""}` : ONE[p.kind], p.area].filter(Boolean).join(" · ")}</div>
              <div className="pl-4 text-[12px] text-foreground/75">
                {p.visit
                  ? <>Visited {time(p.visit.inAt)}{p.visit.verified ? " · on location" : p.visit.distanceM !== null ? ` · ${p.visit.distanceM} m away` : " · not verified"}{p.visit.outcome ? ` · ${OUTCOME_LABEL[p.visit.outcome] ?? p.visit.outcome}` : ""}</>
                  : <span className="text-foreground/50">Not visited</span>}
              </div>
              {p.visit?.nextOrderOn || p.visit?.nextOrderValue ? (
                <div className="pl-4 text-[12px] text-foreground/75">Next order {[p.visit.nextOrderOn ? shortDay(p.visit.nextOrderOn) : null, p.visit.nextOrderValue ? `about ${inr(p.visit.nextOrderValue)}` : null].filter(Boolean).join(", ")}</div>
              ) : null}
              {p.visit?.notes ? <div className="pl-4 text-[12px] text-foreground/75">Remark: {p.visit.notes}</div> : null}
              {p.visit?.complaint ? <div className="pl-4 text-[12px] text-foreground">Complaint: {p.visit.complaint}</div> : null}
              {p.orders.length ? (
                <div className="pl-4 text-[12px] text-foreground/75">
                  {p.orders.map((o, i) => (
                    <span key={o.uid}>{i ? ", " : ""}<Link href={`/app-orders/${p.retail ? "retailers" : "distributors"}/${o.uid}`} className="hover:underline">{o.orderId ? `#${o.orderId}` : "Order"}</Link> {inr(o.value)} by {o.placedBy === "officer" && o.by ? o.by : PLACED[o.placedBy].toLowerCase()}</span>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : <p className="px-4 py-6 text-center text-[13px] text-foreground/60">{outlets.length ? "No customer matches." : "No customers are assigned to them yet. Set the sales officer on a customer in the Customer Master."}</p>}
      {otherVisits.length ? (
        <p className="border-t border-border px-4 py-3 text-[12px] text-foreground/70">Also visited (not their customers): {otherVisits.map((v) => `${v.name} at ${time(v.inAt)}${v.verified ? "" : " (not verified)"}`).join(", ")}</p>
      ) : null}
    </SideMapBox>
  );
}
