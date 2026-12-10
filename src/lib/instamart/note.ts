/**
 * Orders placed from a customer's PO mail (Instamart, DMart, Reliance) have notes starting "<chain> PO " - client-safe:
 * the order pages show them as AI.
 */
export const INSTAMART_NOTE = "Instamart PO";
export const DMART_NOTE = "DMart PO";
export const RELIANCE_NOTE = "Reliance PO";
const AI_NOTES = [INSTAMART_NOTE, DMART_NOTE, RELIANCE_NOTE];
export const isAiOrder = (notes: string | null | undefined) => !!notes && AI_NOTES.some((n) => notes.startsWith(`${n} `));
