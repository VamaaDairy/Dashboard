import Link from "next/link";
import { Store } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { listChains } from "@/lib/customers/chains";

export const dynamic = "force-dynamic";

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

/**
 * Customer Master > Chains: customers with several stores billed together (D-Mart, Anantra Mart, Shree Mega Mart ...).
 * Found from the Tally ledger: two or more active customers on one ledger are one chain.
 */
export default async function ChainsPage() {
  const chains = await listChains();
  const th = "px-3 py-2 text-left text-[12px] font-medium text-tertiary-foreground";
  const td = "px-3 py-2.5 align-top";
  return (
    <div className="flex flex-1 flex-col bg-background p-4 md:p-6">
      <div className="w-full space-y-4">
        <PageHeader icon={Store} title="Chains"
          subtitle="Customers with several stores billed together. Every customer on the same Tally ledger is one chain; each store keeps its own orders and bills." />
        {chains.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-[14px]">
              <thead className="border-b border-border">
                <tr>
                  <th className={th}>Chain (Tally ledger)</th>
                  <th className={`${th} text-right`}>Stores</th>
                  <th className={th}>Channel</th>
                  <th className={th}>Price list</th>
                  <th className={`${th} text-right`}>Last 90 days</th>
                  <th className={th}>Last order</th>
                </tr>
              </thead>
              <tbody>
                {chains.map((c) => (
                  <tr key={c.ledger} className="border-b border-border/60">
                    <td className={td}><Link href={`/customers/chain/${encodeURIComponent(c.ledger)}`} className="font-medium text-foreground hover:underline">{c.ledger}</Link></td>
                    <td className={`${td} text-right tabular-nums`}>{c.active}{c.stores > c.active ? <span className="text-foreground/50"> +{c.stores - c.active} inactive</span> : null}</td>
                    <td className={`${td} text-foreground/75`}>{c.channels}</td>
                    <td className={`${td} text-foreground/75`}>{c.priceList}</td>
                    <td className={`${td} text-right tabular-nums`}>{c.value90 ? <>{inr(c.value90)}<div className="text-[12px] text-foreground/60">{c.orders90} orders</div></> : ""}</td>
                    <td className={`${td} text-foreground/70`}>{c.lastOrder ? new Date(c.lastOrder).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="py-10 text-center text-[14px] text-foreground/70">No two customers share a Tally ledger yet.</p>}
      </div>
    </div>
  );
}
