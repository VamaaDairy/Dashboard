"use client";

import type { MasterVehicle } from "@/lib/dispatch";

/**
 * The trip's vehicle: one of the transporter's vehicles in the Transport master (with its driver), or a number typed
 * for a vehicle not in the master.
 */
export function VehiclePick({ vehicles, vehicleId, vehicleNo, onChange, className = "" }: {
  vehicles: MasterVehicle[];
  vehicleId: string;
  vehicleNo: string;
  onChange: (v: { vehicleId: string; vehicleNo: string }) => void;
  className?: string;
}) {
  const typing = !vehicleId;
  const input = (
    <input value={vehicleNo} onChange={(e) => onChange({ vehicleId: "", vehicleNo: e.target.value.toUpperCase() })} placeholder="Vehicle no."
      className={`h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-sm uppercase text-foreground ${className}`} />
  );
  if (!vehicles.length) return input;
  return (
    <span className="flex gap-2">
      <select aria-label="Vehicle" value={vehicleId || "other"}
        onChange={(e) => {
          const v = vehicles.find((x) => x.id === e.target.value);
          onChange(v ? { vehicleId: v.id, vehicleNo: v.vehicleNo } : { vehicleId: "", vehicleNo: "" });
        }}
        className={`h-9 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-sm text-foreground ${className}`}>
        {vehicles.map((v) => <option key={v.id} value={v.id}>{v.vehicleNo}{v.driverName ? ` · ${v.driverName}` : ""}</option>)}
        <option value="other">Other vehicle…</option>
      </select>
      {typing ? input : null}
    </span>
  );
}

/** The vehicles a trip can go with: the login's transporter's, else the route's transporter's (Transport master). */
export function vehiclesFor(all: MasterVehicle[], masterId: string | null | undefined): MasterVehicle[] {
  return masterId ? all.filter((v) => v.masterId === masterId) : [];
}
