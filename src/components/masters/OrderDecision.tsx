"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { decideOrderAction } from "@/app/orders/portalOrder/actions";

/** Confirm / Cancel buttons of a pending primary order. */
export function OrderDecision({ id, orderId, decide = decideOrderAction, size = "sm" }: {
  id: string;
  orderId: string;
  /** The server action that saves the decision; the Primary Order page's by default. */
  decide?: typeof decideOrderAction;
  size?: "sm" | "md";
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const run = (action: "confirm" | "cancel") => {
    let reason: string | undefined;
    if (action === "cancel") {
      const r = window.prompt(`Why is order ${orderId} being cancelled? The distributor will see this.`);
      if (r === null) return;
      reason = r;
    } else if (!window.confirm(`Confirm order ${orderId}?`)) return;
    start(async () => {
      const r = await decide(id, action, reason);
      if (r.ok) {
        setError(null);
        router.refresh();
      } else setError(r.error);
    });
  };

  // both plain: an outline in the text colour, no green or red
  const btn = `${size === "md" ? "h-9 px-4 text-sm" : "h-7 px-2.5 text-xs"} rounded-md border border-border bg-transparent font-medium text-foreground hover:bg-muted disabled:opacity-50`;
  return (
    <div className="flex items-center justify-end gap-1.5">
      {error ? <span className="max-w-48 text-xs text-destructive">{error}</span> : null}
      <button type="button" disabled={pending} onClick={() => run("confirm")} className={btn}>
        Confirm
      </button>
      <button type="button" disabled={pending} onClick={() => run("cancel")} className={btn}>
        Cancel
      </button>
    </div>
  );
}
