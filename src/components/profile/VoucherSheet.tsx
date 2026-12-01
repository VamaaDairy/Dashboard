"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, X } from "lucide-react";

/**
 * A voucher open full screen over the ledger. Esc or Close goes back to the ledger; the arrow keys (and the links)
 * step to the voucher before / after it in the ledger.
 */
export function VoucherSheet({ close, prev, next, children }: { close: string; prev: string | null; next: string | null; children: React.ReactNode }) {
  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") router.push(close, { scroll: false });
      else if (e.key === "ArrowLeft" && prev) router.push(prev, { scroll: false });
      else if (e.key === "ArrowRight" && next) router.push(next, { scroll: false });
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = overflow; };
  }, [router, close, prev, next]);
  const nav = "inline-flex items-center gap-1 rounded-md px-2 py-1 text-[13px] text-tertiary-foreground hover:bg-muted hover:text-foreground";
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-background" role="dialog" aria-modal="true">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2 md:px-8">
        <div className="flex items-center gap-1">
          {prev ? <Link href={prev} scroll={false} className={nav}><ChevronLeft className="size-4" /> Previous</Link> : <span className={`${nav} opacity-40`}><ChevronLeft className="size-4" /> Previous</span>}
          {next ? <Link href={next} scroll={false} className={nav}>Next <ChevronRight className="size-4" /></Link> : <span className={`${nav} opacity-40`}>Next <ChevronRight className="size-4" /></span>}
        </div>
        <Link href={close} scroll={false} className={nav} aria-label="Close"><X className="size-4" /> Close</Link>
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-4xl px-4 py-8 md:px-8">{children}</div>
      </div>
    </div>
  );
}
