"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { adjustWalletAction, depositWalletAction } from "@/app/d2c/customers/[id]/actions";

const MODES = [["cash", "Cash"], ["upi", "UPI"], ["cheque", "Cheque"]] as const;

/**
 * The office's wallet actions. Recharge: money the customer gave Gaia (cash, UPI, cheque) goes into the wallet, with
 * the receipt number. Correction: add or deduct with a reason. Both are kept in the history.
 */
export function WalletAdjust({ customerId }: { customerId: number }) {
  const router = useRouter();
  const [tab, setTab] = useState<"recharge" | "correct">("recharge");
  const [mode, setMode] = useState<(typeof MODES)[number][0]>("cash");
  const [amount, setAmount] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const run = (sign: 1 | -1) =>
    start(async () => {
      const n = Number(amount.replace(/[,\s₹-]/g, ""));
      if (!Number.isFinite(n) || n <= 0) { setError("Enter an amount above zero."); return; }
      const r = tab === "recharge"
        ? await depositWalletAction(customerId, String(n), mode, text)
        : await adjustWalletAction(customerId, String(sign * n), text);
      if (!r.ok) { setError(r.error); setDone(null); return; }
      setError(null); setAmount(""); setText("");
      setDone(tab === "recharge" ? `₹${n.toLocaleString("en-IN")} added.` : null);
      router.refresh();
    });

  const pick = (t: typeof tab) => { setTab(t); setError(null); setDone(null); };
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <div className="flex gap-3 text-[13px]">
        {([["recharge", "Recharge"], ["correct", "Correction"]] as const).map(([k, l]) => (
          <button key={k} type="button" onClick={() => pick(k)}
            className={tab === k ? "font-semibold text-foreground" : "text-muted-foreground hover:text-foreground"}>{l}</button>
        ))}
      </div>
      {tab === "recharge" ? (
        <div className="flex flex-wrap gap-1.5">
          {MODES.map(([k, l]) => (
            <Button key={k} size="sm" variant="outline" aria-pressed={mode === k} className={mode === k ? "border-primary font-semibold text-primary" : "text-muted-foreground"} onClick={() => setMode(k)}>{l}</Button>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Input className="h-8 w-32" inputMode="decimal" placeholder="Amount ₹" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <Input className="h-8 min-w-48 flex-1" placeholder={tab === "recharge" ? "Receipt no. / remark (optional)" : "Reason (kept in the history)"}
          value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <div className="flex gap-2">
        {tab === "recharge" ? (
          <Button size="sm" disabled={pending} onClick={() => run(1)}>Add to wallet</Button>
        ) : (
          <>
            <Button size="sm" disabled={pending} onClick={() => run(1)}>Add</Button>
            <Button size="sm" variant="outline" disabled={pending} onClick={() => run(-1)}>Deduct</Button>
          </>
        )}
      </div>
      {error ? <p className="text-[13px] text-destructive">{error}</p> : null}
      {done ? <p className="text-[13px] text-muted-foreground">{done}</p> : null}
    </div>
  );
}
