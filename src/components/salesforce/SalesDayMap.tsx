"use client";

import { useMemo } from "react";
import { RouteMap } from "@/components/shop/RouteMap";
import { AMBER, GREEN, GREY, NAVY, type MapMarker } from "@/components/shop/route-colors";
import type { LngLat } from "@/lib/shop/track";

export const STATE_COLOUR = { ordered: GREEN, visited: NAVY, ordered_no_visit: AMBER, not_visited: GREY } as const;
export const STATE_LABEL = { ordered: "Visited, ordered", visited: "Visited, no order", ordered_no_visit: "Ordered, not visited", not_visited: "Not visited" } as const;

export interface DayPin { lat: number; lng: number; name: string; state: keyof typeof STATE_COLOUR; note: string }

/**
 * A sales officer's day: the route their phone recorded, where they punched in and out, and each assigned party as a
 * dot coloured by what happened there (named when visited or ordered; every dot's name shows on tap).
 */
export function SalesDayMap({ track, pins, punchIn, punchOut, planned = [], height = "460px" }: {
  track: Array<{ lat: number; lng: number }>;
  pins: DayPin[];
  punchIn: { lat: number; lng: number; time: string } | null;
  punchOut: { lat: number; lng: number; time: string } | null;
  /** the route they should walk (their beats' stores in walking order), drawn dashed */
  planned?: Array<{ lat: number; lng: number }>;
  height?: string;
}) {
  const path = useMemo<LngLat[][]>(() => (track.length ? [track.map((p) => [p.lng, p.lat] as LngLat)] : []), [track]);
  const plan = useMemo<LngLat[] | null>(() => (planned.length > 1 ? planned.map((p) => [p.lng, p.lat] as LngLat) : null), [planned]);
  const markers = useMemo<MapMarker[]>(() => [
    ...pins.map((p) => ({ lat: p.lat, lng: p.lng, color: STATE_COLOUR[p.state], label: p.state === "not_visited" ? "" : p.name, popup: `${p.name} · ${p.note}`, shape: "place" as const })),
    ...(punchIn ? [{ lat: punchIn.lat, lng: punchIn.lng, color: "#111827", label: `Punched in ${punchIn.time}`, popup: `Punched in at ${punchIn.time}` }] : []),
    ...(punchOut ? [{ lat: punchOut.lat, lng: punchOut.lng, color: "#111827", label: `Punched out ${punchOut.time}`, popup: `Punched out at ${punchOut.time}` }] : []),
  ], [pins, punchIn, punchOut]);
  return <RouteMap track={path} planned={plan} markers={markers} height={height} plain />;
}
