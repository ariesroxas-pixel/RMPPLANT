"use client";

import { Button } from "@/components/ui";

/** Prints the page (the menu and header are hidden when printing). */
export function PrintButton({ label = "Print", disabled = false }: { label?: string; disabled?: boolean }) {
  return (
    <Button variant="secondary" className="print:hidden" disabled={disabled} onClick={() => window.print()}>
      {label}
    </Button>
  );
}
