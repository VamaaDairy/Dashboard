/** An order placed from an Instamart PO has notes starting with this (client-safe: the order pages show it as AI). */
export const INSTAMART_NOTE = "Instamart PO";
export const isAiOrder = (notes: string | null | undefined) => !!notes?.startsWith(`${INSTAMART_NOTE} `);
