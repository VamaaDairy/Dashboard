"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Maximize2, Minimize2, Search } from "lucide-react";
import { RouteMap } from "@/components/shop/RouteMap";
import { type MapMarker } from "@/components/shop/route-colors";
import type { LngLat } from "@/lib/shop/track";
import { cn } from "@/lib/utils";
import { KINDS, KIND_LABEL, STATE_COLOUR, STATE_LABEL, TYPE_COLOUR, type Kind } from "./SalesDayMap";

const ONE: Record<Kind, string> = { distributor: "distributor", retailer: "retailer", parlour: "PT / parlour", institution: "institution", mfs: "MFS store", other: "customer" };
const PLACED = { officer: "Sales officer", party: "Party's own app", office: "Office" } as const;
const OUTCOME: Record<string, string> = { order: "Took an order", no_order: "No order", shop_closed: "Shop closed", follow_up: "Follow up" };
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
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
  visit: { inAt: string; verified: boolean; distanceM: number | null; outcome: string | null } | null;
  orders: Array<{ uid: string; orderId: number | null; value: number; placedBy: keyof typeof PLACED; by: string | null }>;
}

/**
 * A sales officer's day, map first: the map fills the space, with what matters floating on it - who and when (top
 * left), which kinds of customer to show and full screen (top right), the legend (bottom left). Below it, a search
 * across their customers and the customers themselves; the search and the kind switches narrow the map and the list
 * together.
 */
export function OfficerMapView({ info, outlets, track, planned = [], punchIn, punchOut, otherVisits = [] }: {
  /** who and when, floating on the map's top left (server-rendered) */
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
  const [full, setFull] = useState(false);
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
      // named when something happened there that day, or when searched for; every pin's name shows on tap
      label: p.state === "not_visited" && !needle ? "" : p.name,
      popup: `${p.name} (${ONE[p.kind]}) · ${STATE_LABEL[p.state]}${p.visit ? ` · in ${time(p.visit.inAt)}` : ""}${p.orders.length ? ` · ${inr(p.orders.reduce((a, o) => a + o.value, 0))}` : ""}`,
      shape: "place" as const,
    })),
    ...(punchIn ? [{ lat: punchIn.lat, lng: punchIn.lng, color: "#111827", label: `Punched in ${time(punchIn.at)}`, popup: `Punched in at ${time(punchIn.at)}` }] : []),
    ...(punchOut ? [{ lat: punchOut.lat, lng: punchOut.lng, color: "#111827", label: `Punched out ${time(punchOut.at)}`, popup: `Punched out at ${time(punchOut.at)}` }] : []),
  ], [shown, by, needle, punchIn, punchOut]);

  // the map redraws to its new size when it goes full screen and back; Esc leaves full screen
  useEffect(() => {
    const t = setTimeout(() => window.dispatchEvent(new Event("resize")), 50);
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setFull(false); };
    if (full) window.addEventListener("keydown", esc);
    return () => { clearTimeout(t); window.removeEventListener("keydown", esc); };
  }, [full]);

  const float = "rounded-lg border border-border bg-background/95 shadow-sm backdrop-blur";
  const chip = (on: boolean) => cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px]", on ? "border-foreground/25 bg-background text-foreground" : "border-border bg-muted/60 text-foreground/45 line-through");
  const seg = (on: boolean) => cn("px-2.5 py-1 text-[12px]", on ? "bg-primary text-primary-foreground" : "text-foreground/70 hover:bg-muted");
  const placed = outlets.filter((p) => p.lat !== null).length;

  return (
    <div className="space-y-4">
      <div className={cn("relative overflow-hidden", full ? "fixed inset-0 z-50 bg-background" : "h-[calc(100vh-7rem)] min-h-[520px] rounded-lg border border-border")}>
        <RouteMap track={path} planned={plan} markers={markers} height="100%" plain />

        {/* one row along the top (clear of the zoom buttons): who and when on the left, the switches on the right; on a
            narrow screen the switches wrap below instead of covering the card */}
        <div className="pointer-events-none absolute top-3 right-14 left-3 z-10 flex flex-wrap items-start justify-between gap-2">
        {info ? <div className={cn(float, "pointer-events-auto w-full max-w-[400px] p-3")}>{info}</div> : <span />}

        <div className={cn(float, "pointer-events-auto flex max-w-[560px] flex-wrap items-center justify-end gap-1.5 p-2")}>
          {counts.map(([k, n]) => (
            <button key={k} type="button" aria-pressed={!hidden.has(k)} className={chip(!hidden.has(k))}
              onClick={() => setHidden((h) => { const x = new Set(h); if (x.has(k)) x.delete(k); else x.add(k); return x; })}>
              <svg width="11" height="14" viewBox="0 0 40 52" aria-hidden="true"><path d={PIN} fill={TYPE_COLOUR[k]} /></svg>
              {KIND_LABEL[k]} {n}
            </button>
          ))}
          <span className="inline-flex overflow-hidden rounded-full border border-border">
            <button type="button" className={seg(by === "type")} onClick={() => setBy("type")}>By kind</button>
            <button type="button" className={seg(by === "visit")} onClick={() => setBy("visit")}>By visits</button>
          </span>
          <button type="button" onClick={() => setFull((f) => !f)} aria-label={full ? "Exit full screen" : "Full screen"} title={full ? "Exit full screen (Esc)" : "Full screen"}
            className="inline-flex size-7 items-center justify-center rounded-md border border-border hover:bg-muted">
            {full ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
          </button>
        </div>
        </div>

        <div className={cn(float, "absolute bottom-3 left-3 z-10 flex max-w-[calc(100%-6rem)] flex-wrap gap-x-3 gap-y-1 px-2.5 py-1.5 text-[11.5px] text-foreground/75")}>
          {by === "visit"
            ? (Object.keys(STATE_LABEL) as Array<keyof typeof STATE_LABEL>).map((k) => (
                <span key={k} className="inline-flex items-center gap-1"><span className="size-2.5 rounded-full" style={{ background: STATE_COLOUR[k] }} />{STATE_LABEL[k]}</span>
              ))
            : <span>Solid: where the phone went · dashed: planned route · named pins: visited or ordered</span>}
          {outlets.length > placed ? <span>{outlets.length - placed} without a map pin</span> : null}
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <label className="relative min-w-64 flex-1 sm:max-w-md">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-foreground/40" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search their customers: name, area, distributor" aria-label="Search their customers"
              className="h-9 w-full rounded-lg border border-input bg-background pr-3 pl-9 text-[14px]" />
          </label>
          <span className="text-[13px] text-foreground/70">{shown.length} of {outlets.length} customers · visited and ordered first</span>
        </div>
        {shown.length ? (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-[13px]">
              <thead className="bg-muted/50 text-left text-[12px] text-foreground/60">
                <tr>
                  <th className="px-3 py-2 font-medium">Customer</th>
                  <th className="px-3 py-2 font-medium">Visited</th>
                  <th className="px-3 py-2 text-right font-medium">Order</th>
                  <th className="px-3 py-2 font-medium">Placed by</th>
                  <th className="px-3 py-2 font-medium">Outcome</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((p) => (
                  <tr key={p.uid} className="border-t border-border">
                    <td className="px-3 py-2">
                      <svg className="mr-1.5 inline align-[-2px]" width="10" height="13" viewBox="0 0 40 52" aria-hidden="true"><path d={PIN} fill={by === "type" ? TYPE_COLOUR[p.kind] : STATE_COLOUR[p.state]} /></svg>
                      <Link href={`/customers/firm/${p.uid}`} className="hover:underline">{p.name}</Link>
                      <span className="text-foreground/55">{[p.retail ? `retailer${p.parent ? ` of ${p.parent}` : ""}` : ONE[p.kind], p.area].filter(Boolean).map((x) => ` · ${x}`).join("")}</span>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {p.visit ? <>{time(p.visit.inAt)}<span className="text-foreground/55">{p.visit.verified ? " · on location" : p.visit.distanceM !== null ? ` · ${p.visit.distanceM} m away` : " · not verified"}</span></> : <span className="text-foreground/55">Not visited</span>}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {p.orders.map((o) => (
                        <div key={o.uid}><Link href={`/app-orders/${p.retail ? "retailers" : "distributors"}/${o.uid}`} className="hover:underline">{o.orderId ? `#${o.orderId}` : "Order"}</Link> · {inr(o.value)}</div>
                      ))}
                    </td>
                    <td className="px-3 py-2 text-foreground/75">{[...new Set(p.orders.map((o) => (o.placedBy === "officer" && o.by ? `${PLACED.officer} (${o.by})` : PLACED[o.placedBy])))].join(", ")}</td>
                    <td className="px-3 py-2 text-foreground/75">{p.visit?.outcome ? OUTCOME[p.visit.outcome] ?? p.visit.outcome : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="py-6 text-center text-[13px] text-foreground/60">{outlets.length ? "No customer matches." : "No customers are assigned to them yet. Set the sales officer on a customer in the Customer Master."}</p>}
        {otherVisits.length ? (
          <p className="text-[13px] text-foreground/70">Also visited (not their customers): {otherVisits.map((v) => `${v.name} at ${time(v.inAt)}${v.verified ? "" : " (not verified)"}`).join(", ")}</p>
        ) : null}
      </div>
    </div>
  );
}
