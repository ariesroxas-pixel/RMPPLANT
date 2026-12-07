import { ledgerDeltas, type LedgerEntry, type LedgerEntryType } from "../ledger/entries";
import { roundQty } from "../units";

/** A month is "YYYY-MM". Entry dates are "YYYY-MM-DD" (Philippine calendar day). */
export type Month = string;

export function monthOf(date: string): Month {
  return date.slice(0, 7);
}

export function monthStart(month: Month): string {
  return `${month}-01`;
}

export function monthEnd(month: Month): string {
  const [year, m] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return `${month}-${String(lastDay).padStart(2, "0")}`;
}

export function addMonths(month: Month, count: number): Month {
  const [year, m] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, m - 1 + count, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function monthLabel(month: Month): string {
  const [year, m] = month.split("-").map(Number);
  return new Date(Date.UTC(year, m - 1, 1)).toLocaleDateString("en-PH", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** "December 1–31, 2026" for the MUR "Period Covered" field. */
export function periodCoveredLabel(month: Month): string {
  const [year, m] = month.split("-").map(Number);
  const name = new Date(Date.UTC(year, m - 1, 1)).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
  return `${name} 1–${Number(monthEnd(month).slice(8))}, ${year}`;
}

/** Months from `first` to `last`, inclusive. */
export function monthsBetween(first: Month, last: Month): Month[] {
  const months: Month[] = [];
  for (let m = first; m <= last; m = addMonths(m, 1)) months.push(m);
  return months;
}

export type Balances = Record<string, number>;

export interface DatedEntry {
  id: string;
  entry: LedgerEntry;
}

/** Adds the stock effect of the entries to a starting balance. */
export function applyEntries(start: Balances, entries: DatedEntry[]): Balances {
  const result: Balances = { ...start };
  for (const { entry } of entries) {
    for (const delta of ledgerDeltas(entry)) {
      result[delta.materialCode] = roundQty((result[delta.materialCode] ?? 0) + delta.quantity);
    }
  }
  return result;
}

/** Entries in date order, with a stable order for the same day (as recorded). */
export function chronological<T extends DatedEntry & { recordedAt?: number }>(entries: T[]): T[] {
  return [...entries].sort(
    (a, b) => a.entry.date.localeCompare(b.entry.date) || (a.recordedAt ?? 0) - (b.recordedAt ?? 0),
  );
}

export interface NegativeFlag {
  materialCode: string;
  /** First day the running balance went below zero. */
  date: string;
  balance: number;
}

/** Materials whose running balance went negative, starting from `start`. */
export function negativeStock(start: Balances, entries: (DatedEntry & { recordedAt?: number })[]): NegativeFlag[] {
  const running: Balances = { ...start };
  const flags = new Map<string, NegativeFlag>();
  for (const { entry } of chronological(entries)) {
    for (const delta of ledgerDeltas(entry)) {
      const value = roundQty((running[delta.materialCode] ?? 0) + delta.quantity);
      running[delta.materialCode] = value;
      if (value < 0 && !flags.has(delta.materialCode)) {
        flags.set(delta.materialCode, { materialCode: delta.materialCode, date: entry.date, balance: value });
      }
    }
  }
  // Report the current balance for materials still negative; drop ones that recovered.
  return [...flags.values()]
    .filter((flag) => (running[flag.materialCode] ?? 0) < 0)
    .map((flag) => ({ ...flag, balance: running[flag.materialCode] }));
}

export interface LateSyncFlag {
  id: string;
  type: LedgerEntryType;
  date: string;
  hoursLate: number;
}

/** Entries that reached the server long after they were typed (offline for a long time). */
export function lateSyncs(
  entries: (DatedEntry & { recordedAt?: number; typedAt?: number })[],
  thresholdHours = 24,
): LateSyncFlag[] {
  return entries.flatMap(({ id, entry, recordedAt, typedAt }) => {
    if (recordedAt === undefined || typedAt === undefined) return [];
    const hours = (recordedAt - typedAt) / 3_600_000;
    return hours >= thresholdHours ? [{ id, type: entry.type, date: entry.date, hoursLate: Math.round(hours) }] : [];
  });
}

/** Ids of entries that have been reversed. */
export function reversedEntryIds(entries: DatedEntry[]): Set<string> {
  return new Set(entries.flatMap(({ entry }) => (entry.type === "reversal" ? [entry.reversedEntryId] : [])));
}

export interface PeriodState {
  month: Month;
  status: "open" | "closed";
}

/**
 * The month that can be closed next: the earliest month with activity that isn't closed,
 * provided every earlier month is closed and the month has ended.
 */
export function nextClosableMonth(
  firstActivityMonth: Month | null,
  periods: PeriodState[],
  currentMonth: Month,
): Month | null {
  if (!firstActivityMonth) return null;
  const closed = new Set(periods.filter((p) => p.status === "closed").map((p) => p.month));
  for (let m = firstActivityMonth; m < currentMonth; m = addMonths(m, 1)) {
    if (!closed.has(m)) return m;
  }
  return null;
}

/** Only the most recently closed month can be reopened, so closings stay in sequence. */
export function reopenableMonth(periods: PeriodState[]): Month | null {
  const closed = periods.filter((p) => p.status === "closed").map((p) => p.month);
  return closed.length > 0 ? closed.sort().at(-1)! : null;
}

/** The latest month M such that M and every month before it (from the first activity) are closed. */
export function lastClosedInSequence(firstActivityMonth: Month | null, periods: PeriodState[]): Month | null {
  if (!firstActivityMonth) return null;
  const closed = new Set(periods.filter((p) => p.status === "closed").map((p) => p.month));
  let last: Month | null = null;
  for (let m = firstActivityMonth; closed.has(m); m = addMonths(m, 1)) last = m;
  return last;
}
