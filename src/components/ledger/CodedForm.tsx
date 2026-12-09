"use client";

import type { ReactNode } from "react";

/** Title block of a coded paper form, e.g. "F-PR-3.3 · Rev. 2 10/20/2025". */
export function FormCode({ code, rev, children }: { code: string; rev: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-slate-500">
      <span className="rounded bg-amber-100 px-2 py-0.5 font-semibold text-amber-900">{code}</span>
      <span>{rev}</span>
      {children}
    </div>
  );
}

/** Small numeric cell for the hourly grids of the loader bucket forms. */
export function CountInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <input
      aria-label={label}
      inputMode="decimal"
      autoComplete="off"
      className="w-16 rounded border border-slate-300 px-2 py-1 text-right text-sm tabular-nums focus:border-brand-600 focus:outline-none sm:w-20"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** Free-text cell for the hourly grids (issues during loading / remarks). */
export function NoteInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <input
      aria-label={label}
      autoComplete="off"
      maxLength={200}
      className="w-full min-w-40 rounded border border-slate-300 px-2 py-1 text-sm focus:border-brand-600 focus:outline-none"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** Reads a grid cell: blank is 0, anything else must be a number (NaN is reported by the schema). */
export function cellNumber(text: string | undefined): number {
  const t = (text ?? "").trim();
  return t === "" ? 0 : Number(t.replace(/,/g, ""));
}
