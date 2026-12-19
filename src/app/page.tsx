import { cookies } from "next/headers";
import { Home } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { CycleBar, CyclePdfButton } from "@/components/today/CycleBar";
import { CycleReport } from "@/components/today/CycleReport";
import { userFromToken } from "@/lib/access-server";
import { atLeast, levelFor } from "@/lib/access";
import { productCycle } from "@/lib/production/cycle";
import { today } from "@/lib/dates";

export const dynamic = "force-dynamic";

const pretty = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);

/**
 * Today: the whole product cycle - milk collected, tanks, batches, packing, dispatch - for a day or any period.
 * The figures are for people who can view Production; anyone else sees just the date.
 */
export default async function TodayPage({ searchParams }: PageProps<"/">) {
  const now = today();
  const me = await userFromToken((await cookies()).get("session")?.value);
  if (!me || !atLeast(levelFor(me, "production"), "view")) {
    return (
      <div className="flex flex-1 flex-col bg-background p-4 md:p-6">
        <PageHeader icon={Home} title="Today" subtitle={pretty(now)} />
      </div>
    );
  }

  const sp = await searchParams;
  const a = isDay(sp.from) ? sp.from : now;
  const b = isDay(sp.to) ? sp.to : isDay(sp.from) ? sp.from : now;
  const [from, to] = a <= b ? [a, b] : [b, a];
  const cycle = await productCycle(from, to);
  const when = from === to ? pretty(from) : `${pretty(from)} to ${pretty(to)}`;

  return (
    <div className="flex flex-1 flex-col bg-background p-4 md:p-6">
      <div className="w-full space-y-6">
        <PageHeader
          icon={Home}
          title="Today"
          subtitle={`Milk to truck · ${when}`}
          actions={
            <CyclePdfButton title={`Gaia-Product-Cycle-${from === to ? from : `${from}-to-${to}`}`}>
              <h1 className="text-xl font-semibold">Gaia product cycle report</h1>
              <p className="mb-6 text-sm">{when}</p>
              <CycleReport c={cycle} />
            </CyclePdfButton>
          }
        />
        <CycleBar from={from} to={to} today={now} />
        <CycleReport c={cycle} />
      </div>
    </div>
  );
}
