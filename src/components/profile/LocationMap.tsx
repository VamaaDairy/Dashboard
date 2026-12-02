"use client";

import { useMemo } from "react";
import { RouteMap } from "@/components/shop/RouteMap";
import { NAVY } from "@/components/shop/route-colors";

/** A small square map with one pin: where this customer is (their saved map pin). */
export function LocationMap({ lat, lng, label }: { lat: number; lng: number; label: string }) {
  const markers = useMemo(() => [{ lat, lng, label, color: NAVY, shape: "place" as const }], [lat, lng, label]);
  return (
    <div className="aspect-square w-full">
      <RouteMap track={[]} markers={markers} height="100%" plain />
    </div>
  );
}
