"use client";

import { useEffect, useRef, useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A map with its panel beside it, never over it: the map takes all the room the panel leaves and nothing is drawn on
 * top of it. The two fill the rest of the screen below where they start (at least `min` px); the panel's top row has
 * the title and the button for the browser's own full screen. On a narrow screen the panel goes below the map.
 */
export function SideMapBox({ map, title, children, min = 520, width = "sm:w-[400px]" }: {
  map: React.ReactNode;
  title: React.ReactNode;
  children: React.ReactNode;
  min?: number;
  /** the panel's width from the small breakpoint up */
  width?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [h, setH] = useState<number | null>(null);
  const [full, setFull] = useState(false);
  useEffect(() => {
    const fit = () => {
      const el = box.current;
      if (!el || document.fullscreenElement) return;
      setH(Math.max(min, Math.round(window.innerHeight - (el.getBoundingClientRect().top + window.scrollY) - 8)));
    };
    const onFull = () => setFull(document.fullscreenElement === box.current);
    fit();
    window.addEventListener("resize", fit);
    document.addEventListener("fullscreenchange", onFull);
    return () => { window.removeEventListener("resize", fit); document.removeEventListener("fullscreenchange", onFull); };
  }, [min]);
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void box.current?.requestFullscreen?.();
  };
  return (
    <div ref={box} style={full ? undefined : { height: h ?? min }}
      className={cn("flex flex-col overflow-hidden rounded-xl border border-border bg-background sm:flex-row", full && "h-screen w-screen rounded-none border-0")}>
      <div className="relative min-h-0 flex-1">{map}</div>
      <aside className={cn("flex h-[45%] w-full shrink-0 flex-col overflow-hidden border-t border-border sm:h-auto sm:border-t-0 sm:border-l", width)}>
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
          <div className="min-w-0 flex-1">{title}</div>
          <button type="button" onClick={toggle} title={full ? "Leave full screen" : "Full screen"} aria-label={full ? "Leave full screen" : "Full screen"}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground">
            {full ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </aside>
    </div>
  );
}
