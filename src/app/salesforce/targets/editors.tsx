"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { copyTargetsAction, saveTargetAction } from "./actions";

/** A ₹ box that saves when it loses focus or Enter is pressed; empty clears the target. */
export function TargetInput({ staffUid, month, value, disabled }: { staffUid: string; month: string; value: number | null; disabled?: boolean }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const [state, setState] = useState<"" | "saving" | "saved" | string>("");
  const [, start] = useTransition();
  const router = useRouter();
  const save = () => {
    const t = text.replace(/[,\s₹]/g, "");
    const v = t === "" ? null : Number(t);
    if (v === value || (v !== null && !Number.isFinite(v))) { if (v !== null && !Number.isFinite(v)) setState("Enter a number"); return; }
    setState("saving");
    start(async () => {
      const r = await saveTargetAction(staffUid, month, v);
      setState(r.ok ? "saved" : r.error);
      if (r.ok) router.refresh();
    });
  };
  return (
    <span className="inline-flex items-center gap-2">
      <span className="relative">
        <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-[13px] text-foreground/50">₹</span>
        <input
          inputMode="numeric" value={text} disabled={disabled} placeholder="Target"
          onChange={(e) => { setText(e.target.value); setState(""); }}
          onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          className="h-8 w-36 rounded-lg border border-input bg-background pr-2 pl-6 text-right text-[14px] tabular-nums disabled:opacity-60"
        />
      </span>
      <span className="w-14 text-[12px] text-foreground/60">{state === "saving" ? "Saving…" : state === "saved" ? "Saved" : state}</span>
    </span>
  );
}

export function CopyLastMonth({ month }: { month: string }) {
  const [msg, setMsg] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" disabled={pending} className="h-8 rounded-lg border border-border px-3 text-[13px] hover:bg-muted disabled:opacity-60"
        onClick={() => start(async () => {
          const r = await copyTargetsAction(month);
          setMsg(r.ok ? (r.copied ? `Copied ${r.copied}` : "Nothing to copy") : r.error);
          if (r.ok) router.refresh();
        })}>
        Copy last month
      </button>
      {msg ? <span className="text-[12px] text-foreground/60">{msg}</span> : null}
    </span>
  );
}
