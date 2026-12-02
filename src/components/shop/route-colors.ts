/** Colours shared by the route maps (server pages and the client map), kept out of the "use client" file. */
export const NAVY = "#2B3990";
export const GREEN = "#1E8E3E";
export const AMBER = "#D97706";
export const GREY = "#6B7280";

/** shape "place": a location pin (a customer - distributor, retailer, store) instead of a dot or a label pill */
export interface MapMarker { lng: number; lat: number; label: string; color: string; popup?: string; shape?: "place" }

/** A location pin in this colour (its tip is the point), with an optional name beside it. */
export function placePin(color: string, label?: string): HTMLElement {
  const el = document.createElement("div");
  el.style.cssText = "display:flex;align-items:flex-start;gap:4px;height:34px;cursor:pointer";
  const pin = document.createElement("div");
  pin.style.cssText = "position:relative;width:26px;height:34px;flex:none;filter:drop-shadow(0 1px 2px rgba(0,0,0,.4))";
  pin.innerHTML = `<svg width="26" height="34" viewBox="0 0 40 52" aria-hidden="true"><path d="M20 50C20 50 3 31 3 19a17 17 0 0 1 34 0c0 12-17 31-17 31z" fill="${color}" stroke="#fff" stroke-width="2.5"/><circle cx="20" cy="19" r="6.5" fill="#fff"/></svg>`;
  el.append(pin);
  if (label) {
    const t = document.createElement("span");
    t.style.cssText = "margin-top:3px;font:600 12px/1.2 system-ui,-apple-system,sans-serif;color:#1f2329;white-space:nowrap;text-shadow:0 0 2px #fff,0 0 2px #fff,0 0 3px #fff,0 0 4px #fff";
    t.textContent = label;
    el.append(t);
  }
  return el;
}

/**
 * One colour per trip when several share a map (Dispatch Live). Green and amber are left out: they mean delivered and
 * not delivered / off the planned road. They repeat after eight.
 */
export const TRIP_COLOURS = ["#2B3990", "#7C3AED", "#0E7490", "#BE185D", "#1D4ED8", "#9A3412", "#6B21A8", "#B91C1C"];

/** One colour per route when all routes share a map (Dispatch: Routes, the Plan map). They repeat after twelve. */
export const ROUTE_COLOURS = ["#2B3990", "#1E8E3E", "#D97706", "#B91C1C", "#7C3AED", "#0E7490", "#BE185D", "#4D7C0F", "#9A3412", "#1D4ED8", "#047857", "#6B21A8"];
