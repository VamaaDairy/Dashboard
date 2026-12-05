"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Lock, Send } from "lucide-react";
import type { DayHandover } from "@/lib/route-orders/handover";
import { sendDayAction } from "./sheet-actions";

const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Where the delivery day stands between MIS and Logistics. MIS sees what is sent and the Send button (only when
 * nothing is pending); Logistics sees what it has received and what is still with MIS.
 */
export function HandoverBar({ date, day, mode, canSend, byOrderDate }: {
  date: string;
  day: DayHandover;
  mode: "mis" | "logistics";
  canSend: boolean;
  /** the sheet is showing by order date: sending goes by the delivery date */
  byOrderDate?: boolean;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const sentLine = day.lots.length
    ? day.lots.map((l) => `${day.lots.length > 1 ? `Lot ${l.lot}: ` : ""}${s(l.orders, "order")} on ${l.at} by ${l.by}`).join(" · ")
    : null;

  if (mode === "logistics") {
    const withMis = day.waiting + day.pending;
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-y border-border py-2 text-sm">
        <Lock className="size-4 text-primary" />
        <span className="font-medium">{sentLine ? `Sent by MIS: ${sentLine}` : "MIS has not sent this day's orders yet."}</span>
        {withMis ? <span className="text-muted-foreground">{s(withMis, "more order")} still with MIS</span> : null}
      </div>
    );
  }

  const more = day.lots.length > 0;
  const blocked = day.pending > 0 || day.waiting === 0 || !canSend || byOrderDate;
  const why = byOrderDate ? "Switch to Delivery date to send this day."
    : day.pending ? `${s(day.pending, "order is", "orders are")} still pending: confirm or cancel ${day.pending === 1 ? "it" : "them"} first.`
    : day.waiting === 0 ? (more ? "Everything for this day is with Logistics." : "No confirmed orders for this day yet.")
    : !canSend ? "Only MIS can send." : null;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-y border-border py-2 text-sm">
      {sentLine ? <span className="inline-flex items-center gap-1.5 font-medium"><Lock className="size-4 text-primary" />Fixed and with Logistics: {sentLine}</span> : <span className="font-medium">Not sent to Logistics yet</span>}
      {why ? <span className="text-muted-foreground">{why}</span> : null}
      <button
        type="button"
        disabled={blocked || busy}
        onClick={() => {
          const msg = `Send ${s(day.waiting, "confirmed order")} for ${date} to Logistics?\n\nOnce sent they are fixed: nobody (MIS, the apps, the order page) can change or cancel them.`;
          if (!window.confirm(msg)) return;
          start(async () => {
            const r = await sendDayAction(date);
            if (!r.ok) window.alert(r.error);
            else {
              const lines = [`Sent ${s(r.orders, "order")} to Logistics.`];
              if (r.trips.length) lines.push("", "Trips made, waiting for Logistics to confirm the dispatch:", ...r.trips.map((t) => `• ${t.route}: ${s(t.stops, "stop")}${t.joined ? " (added to its trip)" : ""}`));
              if (r.manual.length) lines.push("", `No Delivery app login, plan in Dispatch: ${r.manual.join(", ")}`);
              if (r.tripErrors.length) lines.push("", `Trips not made: ${r.tripErrors.join("; ")}`);
              window.alert(lines.join("\n"));
            }
            router.refresh();
          });
        }}
        className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50"
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
        {more ? (day.waiting ? `Send ${day.waiting} more to Logistics` : "Sent") : `Send to Logistics${day.waiting ? ` (${day.waiting})` : ""}`}
      </button>
    </div>
  );
}

