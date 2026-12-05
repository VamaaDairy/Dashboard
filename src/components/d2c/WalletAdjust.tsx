"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { adjustWalletAction } from "@/app/d2c/customers/[id]/actions";

/** Add money to a customer's wallet, or deduct it (minus amount), with a reason that the history keeps. */
export function WalletAdjust({ customerId }: { customerId: number }) {
  const router = useRouter();
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const go = (sign: 1 | -1) =>
    start(async () => {
      const n = Number(amount.replace(/[,\s₹-]/g, ""));
      if (!Number.isFinite(n) || n <= 0) { setError("Enter an amount above zero."); return; }
      const r = await adjustWalletAction(customerId, String(sign * n), reason);
      if (!r.ok) { setError(r.error); return; }
      setError(null); setAmount(""); setReason("");
      router.refresh();
    });
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <div className="flex flex-wrap gap-2">
        <Input className="h-8 w-32" inputMode="decimal" placeholder="Amount ₹" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <Input className="h-8 min-w-48 flex-1" placeholder="Reason (kept in the history)" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <div className="flex gap-2">
        <Button size="sm" disabled={pending} onClick={() => go(1)}>Add to wallet</Button>
        <Button size="sm" variant="outline" disabled={pending} onClick={() => go(-1)}>Deduct</Button>
      </div>
      {error ? <p className="text-[13px] text-destructive">{error}</p> : null}
    </div>
  );
}
