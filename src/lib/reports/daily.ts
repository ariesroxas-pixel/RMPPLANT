import { reversedEntryIds, type DatedEntry } from "../inventory/balances";
import type { BlendingEntry, DeliveryEntry, LoaderEntry, WasteEntry } from "../ledger/entries";
import { roundQty } from "../units";

/** One material's total for one day. */
export interface DailyCell {
  /** cu.m added to (or taken from) stock. */
  quantity: number;
  /** Loader buckets counted (production / blending by buckets). */
  buckets: number;
  /** Tonnes from Mobile Automation. */
  tons: number;
  entries: number;
}

export interface DailyRow {
  date: string;
  materialCode: string;
  kind: "production" | "waste" | "blending" | "delivery" | "feed";
  cell: DailyCell;
}

function add(map: Map<string, DailyRow>, row: Omit<DailyRow, "cell">, quantity: number, buckets = 0, tons = 0) {
  const key = `${row.date}|${row.materialCode}|${row.kind}`;
  const found = map.get(key) ?? { ...row, cell: { quantity: 0, buckets: 0, tons: 0, entries: 0 } };
  found.cell = {
    quantity: roundQty(found.cell.quantity + quantity),
    buckets: roundQty(found.cell.buckets + buckets),
    tons: roundQty(found.cell.tons + tons),
    entries: found.cell.entries + 1,
  };
  map.set(key, found);
}

function sorted(map: Map<string, DailyRow>): DailyRow[] {
  return [...map.values()].sort(
    (a, b) =>
      a.date.localeCompare(b.date) || a.materialCode.localeCompare(b.materialCode) || a.kind.localeCompare(b.kind),
  );
}

function inRange(entries: DatedEntry[], from: string, to: string) {
  const reversed = reversedEntryIds(entries);
  return entries.filter((e) => !reversed.has(e.id) && e.entry.date >= from && e.entry.date <= to);
}

/**
 * Finished goods produced per day per material: loader bucket form / Mobile Automation output,
 * waste estimates and blended base course. Reversed entries are left out.
 */
export function dailyProduction(entries: DatedEntry[], from: string, to: string): DailyRow[] {
  const map = new Map<string, DailyRow>();
  for (const { entry } of inRange(entries, from, to)) {
    if (entry.type === "production") {
      const e = entry as LoaderEntry;
      add(
        map,
        { date: e.date, materialCode: e.materialCode, kind: "production" },
        e.quantity,
        e.buckets ?? 0,
        e.tons ?? 0,
      );
    } else if (entry.type === "waste") {
      const e = entry as WasteEntry;
      add(map, { date: e.date, materialCode: e.materialCode, kind: "waste" }, e.quantity);
    } else if (entry.type === "blending") {
      const e = entry as BlendingEntry;
      add(map, { date: e.date, materialCode: e.outputMaterial, kind: "blending" }, e.quantity, e.buckets);
    }
  }
  return sorted(map);
}

/** Raw materials received (deliveries) and hauled to the crusher (feed) per day per material. */
export function dailyRaw(entries: DatedEntry[], from: string, to: string): DailyRow[] {
  const map = new Map<string, DailyRow>();
  for (const { entry } of inRange(entries, from, to)) {
    if (entry.type === "delivery") {
      const e = entry as DeliveryEntry;
      add(map, { date: e.date, materialCode: e.materialCode, kind: "delivery" }, e.quantity);
    } else if (entry.type === "feed") {
      const e = entry as LoaderEntry;
      add(map, { date: e.date, materialCode: e.materialCode, kind: "feed" }, e.quantity, e.buckets ?? 0);
    }
  }
  return sorted(map);
}

/** Every date from `from` to `to` inclusive (YYYY-MM-DD). */
export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (d <= end && out.length < 400) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** Whole days from `from` to `to`. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** `date` moved by `days` (negative = earlier). */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Pivot: date → material → quantity, for rows of the given kinds. */
export function pivot(rows: DailyRow[], kinds: DailyRow["kind"][]): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const r of rows) {
    if (!kinds.includes(r.kind)) continue;
    const day = out.get(r.date) ?? new Map<string, number>();
    day.set(r.materialCode, roundQty((day.get(r.materialCode) ?? 0) + r.cell.quantity));
    out.set(r.date, day);
  }
  return out;
}

export type StockLevel = "ok" | "reorder" | "critical" | "negative";

/** Stock status against a material's reorder point and critical level (0 = not set). */
export function stockLevel(onHand: number, reorderPoint: number, criticalLevel: number): StockLevel {
  if (onHand < 0) return "negative";
  if (criticalLevel > 0 && onHand <= criticalLevel) return "critical";
  if (reorderPoint > 0 && onHand <= reorderPoint) return "reorder";
  return "ok";
}
