"use client";

import { useEffect, useMemo, useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { RouteMap } from "@/components/shop/RouteMap";
import { AMBER, GREEN, GREY, NAVY, type MapMarker } from "@/components/shop/route-colors";
import type { LngLat } from "@/lib/shop/track";
import { cn } from "@/lib/utils";

export const STATE_COLOUR = { ordered: GREEN, visited: NAVY, ordered_no_visit: AMBER, not_visited: GREY } as const;
export const STATE_LABEL = { ordered: "Visited, ordered", visited: "Visited, no order", ordered_no_visit: "Ordered, not visited", not_visited: "Not visited" } as const;

/** Each kind of customer its own pin colour; only DB / SS are distributors. */
export const KINDS = ["distributor", "retailer", "parlour", "institution", "mfs", "other"] as const;
export type Kind = (typeof KINDS)[number];
export const TYPE_COLOUR: Record<Kind, string> = {
  distributor: NAVY, retailer: "#BE185D", parlour: "#0E7490", institution: "#7C3AED", mfs: "#9A3412", other: GREY,
};
export const KIND_LABEL: Record<Kind, string> = {
  distributor: "Distributors", retailer: "Retailers", parlour: "PT / parlours", institution: "Institutions", mfs: "MFS stores", other: "Others",
};
const ONE: Record<Kind, string> = { distributor: "distributor", retailer: "retailer", parlour: "parlour", institution: "institution", mfs: "MFS store", other: "customer" };

export interface DayPin { lat: number; lng: number; name: string; state: keyof typeof STATE_COLOUR; note: string; kind: Kind }

/**
 * A sales officer's map: the route their phone recorded, where they punched in and out, the planned route, and every
 * party assigned to them as a location pin - distributors and retailers in their own colours (or coloured by what
 * happened there today). Either kind can be hidden; the map is big, and full screen on a tap.
 */
export function SalesDayMap({ track, pins, punchIn, punchOut, planned = [] }: {
  track: Array<{ lat: number; lng: number }>;
  pins: DayPin[];
  punchIn: { lat: number; lng: number; time: string } | null;
  punchOut: { lat: number; lng: number; time: string } | null;
  /** the route they should walk (their beats' stores in walking order), drawn dashed */
  planned?: Array<{ lat: number; lng: number }>;
}) {
  const [hidden, setHidden] = useState<Set<Kind>>(new Set());
  const [by, setBy] = useState<"type" | "visit">("type");
  const [full, setFull] = useState(false);
  const counts = useMemo(() => KINDS.map((k) => [k, pins.filter((p) => p.kind === k).length] as const).filter(([, n]) => n > 0), [pins]);
  const path = useMemo<LngLat[][]>(() => (track.length ? [track.map((p) => [p.lng, p.lat] as LngLat)] : []), [track]);
  const plan = useMemo<LngLat[] | null>(() => (planned.length > 1 ? planned.map((p) => [p.lng, p.lat] as LngLat) : null), [planned]);
  const markers = useMemo<MapMarker[]>(() => [
    ...pins
      .filter((p) => !hidden.has(p.kind))
      .map((p) => ({
        lat: p.lat, lng: p.lng,
        color: by === "type" ? TYPE_COLOUR[p.kind] : STATE_COLOUR[p.state],
        // named when something happened there today; every pin's name shows on tap
        label: p.state === "not_visited" ? "" : p.name,
        popup: `${p.name} (${ONE[p.kind]}) · ${p.note}`,
        shape: "place" as const,
      })),
    ...(punchIn ? [{ lat: punchIn.lat, lng: punchIn.lng, color: "#111827", label: `Punched in ${punchIn.time}`, popup: `Punched in at ${punchIn.time}` }] : []),
    ...(punchOut ? [{ lat: punchOut.lat, lng: punchOut.lng, color: "#111827", label: `Punched out ${punchOut.time}`, popup: `Punched out at ${punchOut.time}` }] : []),
  ], [pins, hidden, by, punchIn, punchOut]);

  // the map redraws to its new size when it goes full screen and back; Esc leaves full screen
  useEffect(() => {
    const t = setTimeout(() => window.dispatchEvent(new Event("resize")), 50);
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setFull(false); };
    if (full) window.addEventListener("keydown", esc);
    return () => { clearTimeout(t); window.removeEventListener("keydown", esc); };
  }, [full]);

  const chip = (on: boolean) => cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px]", on ? "border-foreground/30 bg-background text-foreground" : "border-border bg-muted/40 text-foreground/50 line-through");
  const seg = (on: boolean) => cn("px-2.5 py-1 text-[12px]", on ? "bg-primary text-primary-foreground" : "text-foreground/70 hover:bg-muted");

  return (
    <div className={cn(full ? "fixed inset-0 z-50 flex flex-col bg-background p-3" : "space-y-2")}>
      <div className="flex flex-wrap items-center gap-2">
        {counts.map(([k, n]) => (
          <button key={k} type="button" aria-pressed={!hidden.has(k)} className={chip(!hidden.has(k))}
            onClick={() => setHidden((h) => { const x = new Set(h); if (x.has(k)) x.delete(k); else x.add(k); return x; })}>
            <svg width="11" height="14" viewBox="0 0 40 52" aria-hidden="true"><path d="M20 50C20 50 3 31 3 19a17 17 0 0 1 34 0c0 12-17 31-17 31z" fill={TYPE_COLOUR[k]} /></svg>
            {KIND_LABEL[k]} {n}
          </button>
        ))}
        <span className="ml-1 inline-flex overflow-hidden rounded-full border border-border">
          <button type="button" className={seg(by === "type")} onClick={() => setBy("type")}>Colour by kind</button>
          <button type="button" className={seg(by === "visit")} onClick={() => setBy("visit")}>by today&apos;s visits</button>
        </span>
        <button type="button" onClick={() => setFull((f) => !f)} className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-[12px] hover:bg-muted">
          {full ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}{full ? "Exit full screen" : "Full screen"}
        </button>
      </div>
      <div className={cn("overflow-hidden rounded-lg border border-border", full && "min-h-0 flex-1")}>
        <RouteMap track={path} planned={plan} markers={markers} height={full ? "100%" : "75vh"} plain />
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-foreground/70">
        <span>Solid line: where the phone went · dashed: the planned route</span>
        {by === "visit"
          ? (Object.keys(STATE_LABEL) as Array<keyof typeof STATE_LABEL>).map((k) => (
              <span key={k} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-full" style={{ background: STATE_COLOUR[k] }} />{STATE_LABEL[k]}</span>
            ))
          : <span>Named pins: visited or ordered today</span>}
      </div>
    </div>
  );
}
