"use client";

import { useMemo } from "react";
import { RouteMap } from "@/components/shop/RouteMap";
import { TRIP_COLOURS, type MapMarker } from "@/components/shop/route-colors";

export interface TeamPin { name: string; lat: number; lng: number; note: string }

/** The whole sales team on one map: where each officer is now (or was last seen that day), one colour each. */
export function TeamMap({ pins }: { pins: TeamPin[] }) {
  const markers = useMemo<MapMarker[]>(() => pins.map((p, i) => ({ lat: p.lat, lng: p.lng, color: TRIP_COLOURS[i % TRIP_COLOURS.length], label: p.name, popup: `${p.name} · ${p.note}` })), [pins]);
  return <RouteMap track={[]} markers={markers} height="420px" plain />;
}
