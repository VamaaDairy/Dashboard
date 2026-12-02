import { DemandSheet, type DemandParams } from "../../demand-sheet";

export const dynamic = "force-dynamic";

/** Logistics' demand sheet: only the orders MIS has sent. */
export default async function FixedDemandPage({ searchParams }: { searchParams: Promise<DemandParams> }) {
  return <DemandSheet sp={await searchParams} mode="logistics" />;
}
