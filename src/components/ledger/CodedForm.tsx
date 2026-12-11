"use client";

import type { ReactNode } from "react";
import { MEASURES, MEASURE_LABELS, canMeasure, type Measure } from "@/lib/ledger/entries";
import type { Material } from "@/lib/master/schemas";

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
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <input
      aria-label={label}
      disabled={disabled}
      inputMode="decimal"
      autoComplete="off"
      className="w-16 rounded border border-slate-300 px-2 py-1 text-right text-sm tabular-nums focus:border-brand-600 focus:outline-none disabled:bg-slate-100 sm:w-20"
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

/** The measures a material can be encoded in (those it has a conversion factor for). */
export function measuresFor(m: Material | undefined): Measure[] {
  return m ? MEASURES.filter((how) => canMeasure(m, how)) : [...MEASURES];
}

/** The chosen measure if every material allows it, else the first one they all allow. */
export function pickMeasure(chosen: Measure, allowed: Measure[]): Measure {
  return allowed.includes(chosen) ? chosen : (allowed[0] ?? chosen);
}

/**
 * "Method: ( ) Loader bucket ( ) Mobile Automation (tonnes)": the encoder chooses first (value null
 * until then); a measure with no factor is disabled.
 */
export function MeasureChoice({
  name,
  value,
  allowed,
  onChange,
}: {
  name: string;
  value: Measure | null;
  allowed: Measure[];
  onChange: (value: Measure) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Method"
      className={`flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md px-3 py-2 text-sm ${value ? "bg-slate-50" : "bg-amber-50 ring-1 ring-amber-300"}`}
    >
      <span className="font-medium text-slate-700">Method:</span>
      {MEASURES.map((how) => (
        <label key={how} className={`flex items-center gap-1.5 ${allowed.includes(how) ? "" : "text-slate-400"}`}>
          <input
            type="radio"
            name={name}
            checked={value === how}
            disabled={!allowed.includes(how)}
            onChange={() => onChange(how)}
          />
          {MEASURE_LABELS[how]}
          {!allowed.includes(how) && (
            <span className="text-xs">(no {how === "buckets" ? "bucket capacity" : "unit weight"})</span>
          )}
        </label>
      ))}
      {!value && <span className="text-xs text-amber-800">Choose the method first.</span>}
    </div>
  );
}
