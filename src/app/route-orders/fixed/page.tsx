import { RouteSheet, type SheetParams } from "../route-sheet";

export const dynamic = "force-dynamic";

/** Logistics' route sheet: only the orders MIS has sent, read-only. */
export default async function FixedOrdersPage({ searchParams }: { searchParams: Promise<SheetParams> }) {
  return <RouteSheet sp={await searchParams} mode="logistics" />;
}
