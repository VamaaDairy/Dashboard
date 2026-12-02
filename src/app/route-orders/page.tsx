import { RouteSheet, type SheetParams } from "./route-sheet";

export const dynamic = "force-dynamic";

/** MIS's route sheet: the day's orders, editable, and the Send to Logistics button. */
export default async function RouteSheetPage({ searchParams }: { searchParams: Promise<SheetParams> }) {
  return <RouteSheet sp={await searchParams} mode="mis" />;
}
