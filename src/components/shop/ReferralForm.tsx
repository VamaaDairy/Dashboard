"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { saveReferralAction } from "@/app/shop-orders/referrals/actions";

/** The Refer & Earn amounts, and the switch that shows it in the app. */
export function ReferralForm({ initial }: { initial: { enabled: boolean; referrerAmount: number; friendAmount: number; minOrder: number } }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [v, setV] = useState({ referrerAmount: String(initial.referrerAmount), friendAmount: String(initial.friendAmount), minOrder: String(initial.minOrder) });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const r = await saveReferralAction({ enabled, ...v });
      setMsg(r.ok ? { ok: true, text: "Saved." } : { ok: false, text: r.error });
      if (r.ok) router.refresh();
    });
  const field = (k: keyof typeof v, label: string) => (
    <label className="block space-y-1 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <Input className="h-9 w-40" inputMode="decimal" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
    </label>
  );
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" className="size-4 accent-primary" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        Show Refer &amp; Earn in the app
      </label>
      <div className="flex flex-wrap gap-4">
        {field("referrerAmount", "Customer who shares gets ₹")}
        {field("friendAmount", "New friend gets ₹")}
        {field("minOrder", "Friend's first order at least ₹")}
      </div>
      <div className="flex items-center gap-3">
        <Button size="sm" disabled={pending} onClick={save}>{pending ? "Saving…" : "Save"}</Button>
        {msg ? <span className={`text-[13px] ${msg.ok ? "text-muted-foreground" : "text-destructive"}`}>{msg.text}</span> : null}
      </div>
    </div>
  );
}
