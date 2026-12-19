import Link from "next/link";
import { UsersRound } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { ReferralForm } from "@/components/shop/ReferralForm";
import { canEditShop } from "@/lib/shop/offer-page";
import { listReferrals, referralSetting } from "@/lib/shop/referral";

export const dynamic = "force-dynamic";

const rs = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const date = (d: Date) => new Date(d).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });

/** Marketing > Refer & Earn: the amounts, and who brought whom. */
export default async function ReferralsPage() {
  const [s, rows, canEdit] = await Promise.all([referralSetting(), listReferrals(), canEditShop()]);
  const done = rows.filter((r) => r.status === "rewarded");
  const given = done.reduce((n, r) => n + r.referrer_amount + r.friend_amount, 0);
  return (
    <div className="flex flex-1 flex-col bg-background p-4 md:p-6">
      <div className="w-full space-y-6">
        <PageHeader icon={UsersRound} title="Refer & Earn"
          subtitle="A customer shares their code from the Gaia app. When a new friend who joined with it gets their first order, both are paid in their Gaia wallets, once." />
        {canEdit ? <ReferralForm initial={s} /> : (
          <p className="text-sm">{s.enabled ? `On: ${rs(s.referrerAmount)} to the customer who shares, ${rs(s.friendAmount)} to the friend.` : "Switched off."}</p>
        )}
        <p className="text-sm text-muted-foreground">New amounts count for friends who join from now on. Friends already joined get what they were promised.</p>
        <div className="space-y-2">
          <h2 className="text-sm font-semibold">{rows.length} joined · {done.length} rewarded · {rs(given)} given</h2>
          {rows.length === 0 ? <p className="text-sm text-muted-foreground">Nobody has joined with a code yet.</p> : (
            <div className="overflow-x-auto border-t border-border">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr>{["Shared by", "Friend", "Code", "Joined", "First order", "Reward"].map((h) => <th key={h} className="whitespace-nowrap py-2 pr-4 font-semibold">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="border-t border-border align-top">
                      <td className="py-2 pr-4"><Link className="font-medium hover:underline" href={`/d2c/customers/${r.referrer_id}`}>{r.referrer}</Link><span className="block text-xs text-muted-foreground">{r.referrer_phone}</span></td>
                      <td className="py-2 pr-4"><Link className="font-medium hover:underline" href={`/d2c/customers/${r.friend_id}`}>{r.friend}</Link><span className="block text-xs text-muted-foreground">{r.friend_phone}</span></td>
                      <td className="py-2 pr-4 font-mono text-xs">{r.code}</td>
                      <td className="whitespace-nowrap py-2 pr-4">{date(r.joined_at)}</td>
                      <td className="whitespace-nowrap py-2 pr-4">{r.order_id ? <Link className="font-mono text-xs hover:underline" href={`/app-orders/d2c/${r.order_id}`}>{r.order_no}</Link> : <span className="text-muted-foreground">Not yet</span>}</td>
                      <td className="whitespace-nowrap py-2 pr-4">{rs(r.referrer_amount)} + {rs(r.friend_amount)}<span className="block text-xs text-muted-foreground">{r.rewarded_at ? `Paid ${date(r.rewarded_at)}` : "Waiting"}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
