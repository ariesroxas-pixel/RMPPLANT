import { describe, expect, it } from "vitest";
import type { LedgerEntry } from "../ledger/entries";
import type { Material } from "../master/schemas";
import { applyEntries, type DatedEntry } from "./balances";
import { buildMur, type MurNames } from "./mur";

const material = (code: string, type: Material["type"], murReport: Material["murReport"]): Material => ({
  code,
  name: code === "AGG-34" ? '3/4" Aggregate' : code,
  type,
  murReport,
  bucketCapacity: 1.5,
  unitWeight: 1.6,
  sellingPrice: 0,
  reorderPoint: 0,
  criticalLevel: 0,
  active: true,
});

const MATERIALS = [
  material("BOULDERS", "raw", "boulders"),
  material("RCA", "raw", "rca"),
  material("G1", "product", "aggregates"),
  material("AGG-34", "product", "aggregates"),
  material("BASECOURSE", "blended", "aggregates"),
];

const NAMES: MurNames = {
  suppliers: new Map([["SUP", "Rock Supply"]]),
  operators: new Map([["OP1", "Juan"]]),
  haulers: new Map([["H1", "JMT Trucking"]]),
  mixes: new Map([["BC", "Base course std"]]),
};

let seq = 0;
const e = (fields: Record<string, unknown>) =>
  ({ id: `e${++seq}`, entry: { remarks: "", ...fields } as unknown as LedgerEntry, recordedAt: seq }) as DatedEntry & {
    recordedAt: number;
  };

const DECEMBER = [
  e({ type: "opening", date: "2026-11-30", materialCode: "BOULDERS", quantity: 100 }),
  e({
    type: "delivery",
    date: "2026-12-02",
    supplierCode: "SUP",
    qdrNumber: "1001",
    plateNumber: "ABC 1",
    materialCode: "BOULDERS",
    quantity: 18,
  }),
  e({
    type: "feed",
    date: "2026-12-01",
    operatorCode: "OP1",
    equipment: "WL-2",
    materialCode: "BOULDERS",
    buckets: 40,
    quantity: 72,
  }),
  e({ type: "adjustment", date: "2026-12-05", materialCode: "BOULDERS", quantity: -6, reason: "survey", note: "" }),
  e({
    type: "production",
    date: "2026-12-01",
    operatorCode: "OP1",
    equipment: "",
    materialCode: "G1",
    buckets: 20,
    quantity: 30,
  }),
  e({
    type: "blending",
    date: "2026-12-03",
    operatorCode: "OP1",
    equipment: "",
    mixCode: "BC",
    outputMaterial: "BASECOURSE",
    buckets: 10,
    quantity: 16,
    components: [
      { materialCode: "G1", percent: 75, quantity: 12 },
      { materialCode: "AGG-34", percent: 25, quantity: 4 },
    ],
  }),
  e({
    type: "hauling",
    date: "2026-12-04",
    customerCode: "C1",
    customerPo: "PO-9",
    qdrNumber: "2001",
    haulerCode: "H1",
    plateNumber: "XYZ 9",
    materialCode: "G1",
    basis: "weighbridge",
    weighbridgeTons: 19.5,
    quantity: 12.2,
  }),
  e({
    type: "delivery",
    date: "2027-01-02",
    supplierCode: "SUP",
    qdrNumber: "9",
    plateNumber: "Z",
    materialCode: "BOULDERS",
    quantity: 99,
  }),
];

describe("buildMur — boulders", () => {
  const before = applyEntries(
    {},
    DECEMBER.filter(({ entry }) => entry.date < "2026-12-01"),
  );
  const mur = buildMur("boulders", "2026-12", MATERIALS, before, DECEMBER, NAMES);

  it("reports only the boulders block, in date order with a running balance", () => {
    expect(mur.blocks.map((b) => b.materialCode)).toEqual(["BOULDERS"]);
    const block = mur.blocks[0];
    expect(block.beginning).toBe(100);
    expect(block.events.map((ev) => [ev.date, ev.direction, ev.quantity, ev.totalStock, ev.ending])).toEqual([
      ["2026-12-01", "out", 72, 100, 28],
      ["2026-12-02", "in", 18, 46, 46],
      ["2026-12-05", "out", 6, 46, 40],
    ]);
    expect(block).toMatchObject({ totalIn: 18, totalOut: 78, ending: 40 });
  });

  it("fills the columns from master data", () => {
    const [feed, delivery, adjustment] = mur.blocks[0].events;
    expect(feed).toMatchObject({ party: "Juan", buckets: 40, remarks: "Loader WL-2" });
    expect(delivery).toMatchObject({ party: "Rock Supply", qdrNumber: "1001", plateNumber: "ABC 1" });
    expect(adjustment.remarks).toBe("Adjustment: stockpile survey");
  });

  it("matches the ledger: ending = balance at month end", () => {
    const atEnd = applyEntries(
      {},
      DECEMBER.filter(({ entry }) => entry.date <= "2026-12-31"),
    );
    expect(mur.blocks[0].ending).toBe(atEnd.BOULDERS);
  });
});

describe("buildMur — aggregates", () => {
  const mur = buildMur("aggregates", "2026-12", MATERIALS, {}, DECEMBER, NAMES);
  const block = (code: string) => mur.blocks.find((b) => b.materialCode === code)!;

  it("lists every aggregates material, even without movements", () => {
    expect(mur.blocks.map((b) => b.materialCode)).toEqual(["AGG-34", "BASECOURSE", "G1"]);
  });

  it("shows blending inputs as outgoing and the base course as produced", () => {
    expect(block("AGG-34").events).toMatchObject([
      { direction: "out", quantity: 4, remarks: "Used in blending (Base course std, 25%)" },
    ]);
    expect(block("BASECOURSE").events).toMatchObject([{ direction: "in", quantity: 16, party: "Juan", buckets: 10 }]);
  });

  it("shows hauling with hauler, Q.DR#, P.O. and weighbridge", () => {
    const g1 = block("G1");
    expect(g1.events.map((ev) => ev.direction)).toEqual(["in", "out", "out"]);
    expect(g1.events[2]).toMatchObject({
      party: "JMT Trucking",
      qdrNumber: "2001",
      customerPo: "PO-9",
      remarks: "Weighbridge 19.5 t",
    });
    expect(g1.ending).toBe(5.8);
  });
});
