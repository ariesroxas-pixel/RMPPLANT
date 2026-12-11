"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { BigBenLogo } from "@/components/shell/Brand";

/**
 * Print one document (a slip, a detail view) instead of the whole page: `print(doc)` renders it
 * in a print-only sheet, opens the print dialog, and clears it afterwards. Wrap the page in
 * `<div className={screenClass}>` and render `sheet` next to it.
 */
export function usePrintSheet<T>() {
  // `n` makes printing the same document again open the dialog again.
  const [state, setState] = useState<{ doc: T; n: number } | null>(null);
  useEffect(() => {
    if (state === null) return;
    const done = () => setState(null);
    window.addEventListener("afterprint", done);
    const timer = window.setTimeout(() => {
      window.print();
      // Some browsers don't fire "afterprint"; the page getting focus back also ends it.
      window.addEventListener("focus", done, { once: true });
    }, 50);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("afterprint", done);
      window.removeEventListener("focus", done);
    };
  }, [state]);
  const print = useCallback((doc: T) => setState((s) => ({ doc, n: (s?.n ?? 0) + 1 })), []);
  const doc = state?.doc ?? null;
  return { doc, print, screenClass: doc === null ? "" : "print:hidden" };
}

/** A print-only sheet: hidden on screen. */
export function PrintSheet({ children }: { children: ReactNode }) {
  return <div className="hidden text-[11pt] text-black print:block">{children}</div>;
}

/** Company heading of printed coded forms. */
export function PrintHeading({
  title,
  code,
  rev,
  number,
}: {
  title: string;
  code: string;
  rev: string;
  number?: ReactNode;
}) {
  return (
    <div className="mb-4 flex items-start justify-between gap-4 border-b-2 border-black pb-2">
      <div className="flex items-center gap-3">
        <BigBenLogo className="h-10 w-auto" />
        <div>
          <div className="font-bold">RMP Plant · Big Ben Group</div>
          <div className="text-lg font-bold tracking-wide">{title}</div>
        </div>
      </div>
      <div className="text-right text-xs">
        <div className="font-semibold">{code}</div>
        <div>{rev}</div>
        {number && <div className="mt-1 text-sm">{number}</div>}
      </div>
    </div>
  );
}

/** "Label: value" with an underline, as on the paper forms. */
export function Blank({ label, value, className = "" }: { label: string; value?: ReactNode; className?: string }) {
  return (
    <div className={`flex items-end gap-2 ${className}`}>
      <span className="whitespace-nowrap">{label}</span>
      <span className="min-h-[1.4em] flex-1 border-b border-black px-1 font-semibold">{value}</span>
    </div>
  );
}
