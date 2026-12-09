/** How an outlet visit went, as the officer picks it at check-out. Client-safe: used by the pages too. */
export const OUTCOMES = ["order", "stock_available", "not_interested", "shop_closed", "follow_up", "no_order"] as const;
export type Outcome = (typeof OUTCOMES)[number];
export const isOutcome = (v: unknown): v is Outcome => (OUTCOMES as readonly unknown[]).includes(v);

export const OUTCOME_LABEL: Record<string, string> = {
  order: "Order taken",
  stock_available: "Already has stock",
  not_interested: "Not interested",
  shop_closed: "Shop closed",
  follow_up: "Follow up",
  no_order: "No order",
};

/** What the outlet said on a visit, beyond the response: the remark, the next order they expect and any complaint. */
export interface VisitResponse {
  outcome: string | null;
  notes: string | null;
  nextOrderOn: string | null;
  nextOrderValue: number | null;
  complaint: string | null;
}
