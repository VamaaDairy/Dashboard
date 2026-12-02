import { DemandSheet, type DemandParams } from "../demand-sheet";

export const dynamic = "force-dynamic";

/** MIS's demand sheet: every order of the day, live. */
export default async function ProductTotalsPage({ searchParams }: { searchParams: Promise<DemandParams> }) {
  return <DemandSheet sp={await searchParams} mode="mis" />;
}
