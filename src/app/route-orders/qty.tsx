/**
 * A quantity with its units written out, the same in every cell of the route and demand sheets: 40 pieces of a
 * 24-to-a-crate product read "1 CRT 16 PCS", a whole number of crates "2 CRT", a product sold singly "12 PCS".
 */
export interface QtyUnits {
  /** pieces in one pack (1: sold by the piece) */
  pack: number;
  /** the pack's name, CRT / BOX ...; "CASE" when the master names none */
  unit?: string | null;
  /** a piece's name, PCS / JAR ... */
  base?: string | null;
}

export function qtyParts(pieces: number, u: QtyUnits): Array<[number, string]> {
  const p = Number(u.pack) > 1 ? Number(u.pack) : 1;
  const base = u.base || "PCS";
  if (p === 1) return [[Number(pieces.toFixed(2)), base]];
  const whole = Math.floor((pieces + 1e-9) / p);
  const loose = Number((pieces - whole * p).toFixed(2));
  const out: Array<[number, string]> = [];
  if (whole) out.push([whole, u.unit || "CASE"]);
  if (loose || !whole) out.push([loose, base]);
  return out;
}

/** "1 CRT 16 PCS", as text (titles, exports). */
export const qtyText = (pieces: number, u: QtyUnits) => qtyParts(pieces, u).map(([n, k]) => `${n} ${k}`).join(" ");

/** The quantity in a cell: each number with its unit beside it. */
export function Qty({ pieces, units }: { pieces: number; units: QtyUnits }) {
  return (
    <span className="inline-flex items-baseline justify-end gap-2 whitespace-nowrap">
      {qtyParts(pieces, units).map(([n, k]) => (
        <span key={k} className="inline-flex items-baseline gap-1">
          <span className="num">{n}</span>
          <span className="text-[11px] font-medium text-muted-foreground">{k}</span>
        </span>
      ))}
    </span>
  );
}
