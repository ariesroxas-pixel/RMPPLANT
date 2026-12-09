import { describe, expect, it } from "vitest";
import type { LedgerEntry } from "../ledger/entries";
import type { Material } from "../master/schemas";
import {
  blendingSummary,
  crusherYield,
  digestHasContent,
  digestMessage,
  haulingSummary,
  movementHistory,
  movers,
  type Row,
} from "./reports";

let n = 0;
const r = (entry: Record<string, unknown>): Row & { recordedAt: number } => ({
  id: `e${++n}`,
  entry: { remarks: "", ...entry } as unknown as LedgerEntry,
  recordedAt: n,
});

const mat = (code: string, type: Material["type"]): Material => ({
  code,
  name: code,
  type,
  murReport: "aggregates",
  bucketCapacity: 1.5,
  unitWeight: 1.6,
  sellingPrice: 0,
  reorderPoint: 0,
  criticalLevel: 0,
  active: true,
});
const MATERIALS = [
  mat("BOULDERS", "raw"),
  mat("G1", "product"),
  mat("S1", "product"),
  mat("WASTE", "byproduct"),
  mat("BC", "blended"),
];
const BY_CODE = new Map(MATERIALS.map((m) => [m.code, m]));

const haul = (date: string, fields: Record<string, unknown> = {}) =>
  r({
    type: "hauling",
    date,
    customerCode: "ACME",
    haulerCode: "JMT",
    plateNumber: "ABC 1",
    materialCode: "G1",
    truckVolume: 12,
    basis: "truck-volume",
    variance: 0,
    quantity: 12,
    qdrNumber: `Q${n}`,
    ...fields,
  });

const ROWS = [
  r({ type: "feed", date: "2026-12-01", materialCode: "BOULDERS", quantity: 100 }),
  r({ type: "feed", date: "2026-12-02", materialCode: "BOULDERS", quantity: 100 }),
  r({ type: "production", date: "2026-12-01", materialCode: "G1", quantity: 90 }),
  r({ type: "production", date: "2026-12-02", materialCode: "S1", quantity: 60 }),
  r({ type: "waste", date: "2026-12-02", materialCode: "WASTE", quantity: 30 }),
  r({
    type: "blending",
    date: "2026-12-03",
    mixCode: "BC-STD",
    outputMaterial: "BC",
    buckets: 10,
    quantity: 16,
    components: [
      { materialCode: "G1", percent: 75, quantity: 12 },
      { materialCode: "WASTE", percent: 25, quantity: 4 },
    ],
  }),
  haul("2026-12-03"),
  haul("2026-12-04", { basis: "weighbridge", variance: 0.6, quantity: 12.6 }),
  haul("2026-12-04", {
    customerCode: "OTHER",
    plateNumber: "XYZ 9",
    basis: "weighbridge",
    variance: -1.2,
    quantity: 10.8,
  }),
];

describe("crusher yield", () => {
  it("compares production with feed, keeping waste estimates separate", () => {
    const y = crusherYield(ROWS, BY_CODE);
    expect(y.totalFeed).toBe(200);
    expect(y.totalProduction).toBe(150);
    expect(y.yieldPct).toBe(75);
    expect(y.wastePct).toBe(15);
    expect(y.production).toEqual([
      { materialCode: "G1", quantity: 90 },
      { materialCode: "S1", quantity: 60 },
    ]);
  });

  it("has no yield without feed", () => {
    expect(crusherYield([], BY_CODE).yieldPct).toBeNull();
  });
});

describe("blending", () => {
  it("totals base course produced and inputs per mix", () => {
    expect(blendingSummary(ROWS)).toEqual([
      {
        mixCode: "BC-STD",
        batches: 1,
        buckets: 10,
        produced: 16,
        inputs: [
          { materialCode: "G1", quantity: 12 },
          { materialCode: "WASTE", quantity: 4 },
        ],
      },
    ]);
  });
});

describe("hauling", () => {
  it("groups trips and quantities, with weighbridge variance", () => {
    expect(haulingSummary(ROWS, "truck")).toEqual([
      { key: "ABC 1", trips: 2, quantity: 24.6, weighedTrips: 1, variance: 0.6, variancePct: 5 },
      { key: "XYZ 9", trips: 1, quantity: 10.8, weighedTrips: 1, variance: -1.2, variancePct: -10 },
    ]);
    expect(haulingSummary(ROWS, "customer").map((g) => [g.key, g.trips])).toEqual([
      ["ACME", 2],
      ["OTHER", 1],
    ]);
  });
});

describe("movement history", () => {
  it("lists one material's movements with a running balance", () => {
    const history = movementHistory("G1", 10, ROWS);
    expect(history.map((h) => [h.type, h.in, h.out, h.balance])).toEqual([
      ["production", 90, 0, 100],
      ["blending", 0, 12, 88],
      ["hauling", 0, 12, 76],
      ["hauling", 0, 12.6, 63.4],
      ["hauling", 0, 10.8, 52.6],
    ]);
  });
});

describe("fast and slow movers", () => {
  it("ranks materials by outflow with days of cover", () => {
    const result = movers(ROWS, { BOULDERS: 50, G1: 63.4, S1: 60, WASTE: 26, BC: 16 }, MATERIALS, 10);
    expect(result.map((m) => [m.materialCode, m.outflow, m.speed])).toEqual([
      ["BOULDERS", 200, "fast"],
      ["G1", 47.4, "medium"],
      ["WASTE", 4, "slow"],
      ["S1", 0, "not moving"],
      ["BC", 0, "not moving"],
    ]);
    expect(result[0]).toMatchObject({ perDay: 20, daysOfCover: 2.5 });
  });
});

describe("daily digest", () => {
  it("summarises today's flags", () => {
    const input = {
      date: "2026-12-03",
      negative: [{ name: '3/8" Aggregate', balance: -12, since: "2026-12-03" }],
      low: [{ name: "S1 Sand", onHand: 56, reorderPoint: 80 }],
      duplicates: ["100001"],
      lateSyncs: 0,
      pendingApprovals: 2,
    };
    expect(digestHasContent(input)).toBe(true);
    const { subject, message } = digestMessage(input);
    expect(subject).toBe("IM Bigben daily alerts 2026-12-03: 3 items to review");
    expect(message).toContain('- 3/8" Aggregate: -12 cu.m (below zero since 2026-12-03)');
    expect(message).toContain("- S1 Sand: 56 cu.m (reorder at 80)");
    expect(message).toContain("2 adjustment request(s) waiting for approval.");
    expect(digestHasContent({ ...input, negative: [], low: [], duplicates: [], pendingApprovals: 0 })).toBe(false);
  });
});
