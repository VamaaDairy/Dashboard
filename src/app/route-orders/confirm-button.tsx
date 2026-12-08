"use client";

import { Button } from "@/components/ui/button";

/** A submit button that asks first. */
export function ConfirmButton({ message, children, variant = "outline", className }: {
  message: string; children: React.ReactNode; variant?: "outline" | "link"; className?: string;
}) {
  return (
    <Button type="submit" variant={variant} size="sm" className={className} onClick={(e) => { if (!window.confirm(message)) e.preventDefault(); }}>
      {children}
    </Button>
  );
}
