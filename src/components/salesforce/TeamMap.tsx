"use client";

import { useMemo } from "react";
import { RouteMap } from "@/components/shop/RouteMap";
import { TRIP_COLOURS, type MapMarker } from "@/components/shop/route-colors";

export interface TeamPin { name: string; lat: number; lng: number; note: string }

/**
 * Several points on one map, one colour each: the sales team (where each officer is now), or with `places` a chain's
 * stores, drawn as location pins.
 */
export function TeamMap({ pins, places = false }: { pins: TeamPin[]; places?: boolean }) {
  const markers = useMemo<MapMarker[]>(() => pins.map((p, i) => ({
    lat: p.lat, lng: p.lng, color: TRIP_COLOURS[i % TRIP_COLOURS.length], label: p.name, popup: `${p.name} · ${p.note}`, ...(places ? { shape: "place" as const } : {}),
  })), [pins, places]);
  return <RouteMap track={[]} markers={markers} height="420px" plain />;
}
