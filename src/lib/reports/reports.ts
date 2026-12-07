import type { BlendingEntry, HaulingEntry, LedgerEntry } from "../ledger/entries";
import { ledgerDeltas } from "../ledger/entries";
import type { Material } from "../master/schemas";
import { roundQty } from "../units";

/** Report calculations (docs/SCOPE.md §7). Pure functions over ledger entries. */

export interface Row {
  id: string;
  entry: LedgerEntry;
}

const add = (map: Map<string, number>, key: string, qty: number) => map.set(key, roundQty((map.get(key) ?? 0) + qty));
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

// ---------- crusher yield ----------

export interface YieldReport {
  feed: { materialCode: string; quantity: number }[];
  production: { materialCode: string; quantity: number }[];
  wasteEstimated: number;
  totalFeed: number;
  totalProduction: number;
  /** Measured production ÷ feed, % (waste estimates excluded). */
  yieldPct: number | null;
  /** Estimated waste ÷ feed, %. */
  wastePct: number | null;
}

/** Feed into the crusher vs product loaded to the stockpiles over the period. */
export function crusherYield(rows: Row[], materials: Map<string, Material>): YieldReport {
  const feed = new Map<string, number>();
  const production = new Map<string, number>();
  let waste = 0;
  for (const { entry } of rows) {
    if (entry.type === "feed") add(feed, entry.materialCode, entry.quantity);
    if (entry.type === "production") add(production, entry.materialCode, entry.quantity);
    if (entry.type === "waste") waste = roundQty(waste + entry.quantity);
  }
  const totalFeed = roundQty([...feed.values()].reduce((s, q) => s + q, 0));
  const totalProduction = roundQty([...production.values()].reduce((s, q) => s + q, 0));
  const sorted = (map: Map<string, number>) =>
    [...map.entries()]
      .map(([materialCode, quantity]) => ({ materialCode, quantity }))
      .sort((a, b) =>
        (materials.get(a.materialCode)?.name ?? a.materialCode).localeCompare(
          materials.get(b.materialCode)?.name ?? b.materialCode,
        ),
      );
  return {
    feed: sorted(feed),
    production: sorted(production),
    wasteEstimated: waste,
    totalFeed,
    totalProduction,
    yieldPct: pct(totalProduction, totalFeed),
    wastePct: pct(waste, totalFeed),
  };
}

// ---------- blending ----------

export interface BlendingRow {
  mixCode: string;
  batches: number;
  buckets: number;
  produced: number;
  inputs: { materialCode: string; quantity: number }[];
}

export function blendingSummary(rows: Row[]): BlendingRow[] {
  const byMix = new Map<string, { batches: number; buckets: number; produced: number; inputs: Map<string, number> }>();
  for (const { entry } of rows) {
    if (entry.type !== "blending") continue;
    const b = entry as BlendingEntry;
    const m = byMix.get(b.mixCode) ?? { batches: 0, buckets: 0, produced: 0, inputs: new Map() };
    m.batches += 1;
    m.buckets = roundQty(m.buckets + b.buckets);
    m.produced = roundQty(m.produced + b.quantity);
    for (const c of b.components) add(m.inputs, c.materialCode, c.quantity);
    byMix.set(b.mixCode, m);
  }
  return [...byMix.entries()]
    .map(([mixCode, m]) => ({
      mixCode,
      batches: m.batches,
      buckets: m.buckets,
      produced: m.produced,
      inputs: [...m.inputs.entries()].map(([materialCode, quantity]) => ({ materialCode, quantity })),
    }))
    .sort((a, b) => b.produced - a.produced);
}

// ---------- hauling ----------

export type HaulGrouping = "customer" | "hauler" | "truck" | "material";

export interface HaulGroupRow {
  key: string;
  trips: number;
  quantity: number;
  weighedTrips: number;
  /** Sum of (weighbridge qty − truck volume) for weighed trips, cu.m. */
  variance: number;
  /** Average variance as % of truck volume over weighed trips. */
  variancePct: number | null;
}

export function haulingSummary(rows: Row[], groupBy: HaulGrouping): HaulGroupRow[] {
  const groups = new Map<
    string,
    { trips: number; quantity: number; weighed: number; variance: number; weighedVolume: number }
  >();
  for (const { entry } of rows) {
    if (entry.type !== "hauling") continue;
    const h = entry as HaulingEntry;
    const key = { customer: h.customerCode, hauler: h.haulerCode, truck: h.plateNumber, material: h.materialCode }[
      groupBy
    ];
    const g = groups.get(key) ?? { trips: 0, quantity: 0, weighed: 0, variance: 0, weighedVolume: 0 };
    g.trips += 1;
    g.quantity = roundQty(g.quantity + h.quantity);
    if (h.basis === "weighbridge") {
      g.weighed += 1;
      g.variance = roundQty(g.variance + h.variance);
      g.weighedVolume = roundQty(g.weighedVolume + h.truckVolume);
    }
    groups.set(key, g);
  }
  return [...groups.entries()]
    .map(([key, g]) => ({
      key,
      trips: g.trips,
      quantity: g.quantity,
      weighedTrips: g.weighed,
      variance: g.variance,
      variancePct: pct(g.variance, g.weighedVolume),
    }))
    .sort((a, b) => b.quantity - a.quantity || a.key.localeCompare(b.key));
}

// ---------- movement history (stock card) ----------

export interface MovementRow {
  id: string;
  date: string;
  type: LedgerEntry["type"];
  reference: string;
  in: number;
  out: number;
  balance: number;
}

export function movementHistory(
  materialCode: string,
  opening: number,
  rows: (Row & { recordedAt?: number })[],
): MovementRow[] {
  let balance = opening;
  const sorted = [...rows].sort(
    (a, b) => a.entry.date.localeCompare(b.entry.date) || (a.recordedAt ?? 0) - (b.recordedAt ?? 0),
  );
  return sorted.flatMap(({ id, entry }) =>
    ledgerDeltas(entry)
      .filter((d) => d.materialCode === materialCode)
      .map((d) => {
        balance = roundQty(balance + d.quantity);
        const reference =
          "qdrNumber" in entry
            ? `Q.DR# ${entry.qdrNumber}`
            : entry.type === "blending"
              ? (entry as BlendingEntry).mixCode
              : "";
        return {
          id,
          date: entry.date,
          type: entry.type,
          reference,
          in: d.quantity > 0 ? d.quantity : 0,
          out: d.quantity < 0 ? -d.quantity : 0,
          balance,
        };
      }),
  );
}

// ---------- fast / slow movers ----------

export interface MoverRow {
  materialCode: string;
  /** Quantity going out (hauled, fed, used in blending) over the period. */
  outflow: number;
  perDay: number;
  onHand: number;
  /** On hand ÷ average daily outflow; null when nothing moved. */
  daysOfCover: number | null;
  speed: "fast" | "medium" | "slow" | "not moving";
}

/** Ranks active materials by outflow; the top third is "fast", the bottom third "slow". */
export function movers(rows: Row[], onHand: Record<string, number>, materials: Material[], days: number): MoverRow[] {
  const outflow = new Map<string, number>();
  for (const { entry } of rows) {
    if (entry.type === "adjustment" || entry.type === "reversal" || entry.type === "opening") continue;
    for (const d of ledgerDeltas(entry)) if (d.quantity < 0) add(outflow, d.materialCode, -d.quantity);
  }
  const list = materials
    .filter((m) => m.active)
    .map((m) => {
      const out = outflow.get(m.code) ?? 0;
      const perDay = days > 0 ? Math.round((out / days) * 100) / 100 : 0;
      const stock = onHand[m.code] ?? 0;
      return {
        materialCode: m.code,
        outflow: out,
        perDay,
        onHand: stock,
        daysOfCover: perDay > 0 ? Math.round((stock / perDay) * 10) / 10 : null,
        speed: "not moving" as MoverRow["speed"],
      };
    })
    .sort((a, b) => b.outflow - a.outflow);
  const moving = list.filter((r) => r.outflow > 0);
  const third = Math.max(1, Math.ceil(moving.length / 3));
  moving.forEach((r, i) => {
    r.speed = i < third ? "fast" : i >= moving.length - third && moving.length > 2 ? "slow" : "medium";
  });
  return list;
}

// ---------- daily alert digest ----------

export interface DigestInput {
  date: string;
  negative: { name: string; balance: number; since: string }[];
  low: { name: string; onHand: number; reorderPoint: number }[];
  duplicates: string[];
  lateSyncs: number;
  pendingApprovals: number;
}

export function digestHasContent(d: DigestInput): boolean {
  return d.negative.length + d.low.length + d.duplicates.length + d.lateSyncs + d.pendingApprovals > 0;
}

export function digestMessage(d: DigestInput): { subject: string; message: string } {
  const lines: string[] = [];
  if (d.negative.length) {
    lines.push(
      "NEGATIVE STOCK",
      ...d.negative.map((n) => `- ${n.name}: ${n.balance} cu.m (below zero since ${n.since})`),
      "",
    );
  }
  if (d.low.length) {
    lines.push(
      "LOW STOCK (at or below reorder point)",
      ...d.low.map((l) => `- ${l.name}: ${l.onHand} cu.m (reorder at ${l.reorderPoint})`),
      "",
    );
  }
  if (d.duplicates.length) lines.push("DUPLICATE Q.DR#", ...d.duplicates.map((q) => `- ${q}`), "");
  if (d.lateSyncs)
    lines.push(`${d.lateSyncs} entr${d.lateSyncs === 1 ? "y" : "ies"} synced more than a day after being typed.`, "");
  if (d.pendingApprovals) lines.push(`${d.pendingApprovals} adjustment request(s) waiting for approval.`, "");
  const count = d.negative.length + d.low.length + d.duplicates.length;
  return {
    subject: `CP Inventory daily alerts ${d.date}: ${count} item${count === 1 ? "" : "s"} to review`,
    message: [`Daily alerts for ${d.date}.`, "", ...lines, "Open CP Inventory > Stock balances for details."].join(
      "\n",
    ),
  };
}
