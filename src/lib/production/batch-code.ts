/**
 * Batch numbers for what we pack, in the plant's printed format (db/145_pack_batch_no.sql):
 *
 *   A <product letter> <day 01-31> <month A-L> <year letter> <size letter>      e.g. AA02EIO
 *
 * A = the plant (Vamaa Dairy). Month: A = Jan ... L = Dec. Year: A = 2018 ... I = 2026, J = 2027.
 * The product and size letters are the SKU's own (sku.batch_product / batch_size); no two SKUs share them and a SKU
 * packs once a day, so every batch number is different. MFD is the packing day, UBD = MFD + the SKU's shelf life.
 */

export const PLANT = "A";
const BASE_YEAR = 2018;
const LETTER = /^[A-Z]$/;

/** The batch number of a SKU packed on `day` (YYYY-MM-DD); null when the SKU has no batch letters yet. */
export function batchNo(day: string, product: string | null | undefined, size: string | null | undefined): string | null {
  if (!product || !size || !LETTER.test(product) || !LETTER.test(size)) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const year = Number(m[1]) - BASE_YEAR;
  const month = Number(m[2]);
  if (year < 0 || year > 25 || month < 1 || month > 12) return null;
  return `${PLANT}${product}${m[3]}${String.fromCharCode(64 + month)}${String.fromCharCode(65 + year)}${size}`;
}

/** The MFD a batch number carries (YYYY-MM-DD), and its letters; null when it isn't one of ours. */
export function readBatchNo(no: string): { mfd: string; product: string; size: string } | null {
  const m = /^A([A-Z])(\d{2})([A-L])([A-Z])([A-Z])$/.exec(no.trim().toUpperCase());
  if (!m) return null;
  const year = BASE_YEAR + m[4].charCodeAt(0) - 65;
  const month = m[3].charCodeAt(0) - 64;
  const day = Number(m[2]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return { mfd: d.toISOString().slice(0, 10), product: m[1], size: m[5] };
}

/** Use-before date: MFD + shelf life days; null without a shelf life. */
export function ubdOf(mfd: string, shelfDays: number | null | undefined): string | null {
  if (!shelfDays || shelfDays <= 0) return null;
  const d = new Date(`${mfd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + shelfDays);
  return d.toISOString().slice(0, 10);
}

/** A typed batch letter, upper-cased; "" for none; throws when it isn't one letter. */
export function batchLetter(raw: string | null | undefined, label: string): string {
  const t = String(raw ?? "").trim().toUpperCase();
  if (t && !LETTER.test(t)) throw new Error(`${label}: one letter, A to Z`);
  return t;
}
