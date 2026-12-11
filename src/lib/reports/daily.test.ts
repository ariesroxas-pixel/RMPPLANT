import { describe, expect, it } from "vitest";
import type { DatedEntry } from "../inventory/balances";
import {
  addDays,
  dailyProduction,
  dailyRaw,
  datesBetween,
  periodTotals,
  pivot,
  productionByDay,
  stockLevel,
} from "./daily";

const e = (id: string, entry: Record<string, unknown>): DatedEntry => ({
  id,
  entry: entry as unknown as DatedEntry["entry"],
});

const rows: DatedEntry[] = [
  e("1", { type: "production", date: "2026-12-01", materialCode: "G1", buckets: 10, quantity: 15, method: "buckets" }),
  e("2", {
    type: "production",
    date: "2026-12-01",
    materialCode: "G1",
    buckets: null,
    tons: 32,
    quantity: 20,
    method: "tonnes",
  }),
  e("3", { type: "waste", date: "2026-12-01", materialCode: "FINES", quantity: 4 }),
  e("4", { type: "blending", date: "2026-12-02", outputMaterial: "BASE", buckets: 5, quantity: 7.5, components: [] }),
  e("5", { type: "production", date: "2026-12-02", materialCode: "S1", buckets: 2, quantity: 3 }),
  e("6", { type: "reversal", date: "2026-12-03", reversedEntryId: "5", lines: [] }),
  e("7", { type: "delivery", date: "2026-12-01", materialCode: "BOULDERS", quantity: 12 }),
  e("8", { type: "delivery", date: "2026-12-01", materialCode: "BOULDERS", quantity: 8 }),
  e("9", { type: "feed", date: "2026-12-02", materialCode: "BOULDERS", buckets: 6, quantity: 9 }),
  e("10", { type: "production", date: "2026-11-30", materialCode: "G1", buckets: 1, quantity: 1.5 }),
];

describe("daily reports", () => {
  it("totals production, waste and blending per day per material, without reversed entries", () => {
    const out = dailyProduction(rows, "2026-12-01", "2026-12-31");
    expect(out.map((r) => [r.date, r.materialCode, r.kind, r.cell.quantity, r.cell.buckets, r.cell.tons])).toEqual([
      ["2026-12-01", "FINES", "waste", 4, 0, 0],
      ["2026-12-01", "G1", "production", 35, 10, 32],
      ["2026-12-02", "BASE", "blending", 7.5, 5, 0],
    ]);
  });

  it("totals deliveries and crusher feed", () => {
    const out = dailyRaw(rows, "2026-12-01", "2026-12-02");
    expect(out.map((r) => [r.date, r.kind, r.cell.quantity, r.cell.entries])).toEqual([
      ["2026-12-01", "delivery", 20, 2],
      ["2026-12-02", "feed", 9, 1],
    ]);
    expect(pivot(out, ["delivery"]).get("2026-12-01")?.get("BOULDERS")).toBe(20);
  });

  it("lists dates and moves days", () => {
    expect(datesBetween("2026-12-30", "2027-01-02")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("rates stock against reorder and critical levels", () => {
    expect(stockLevel(100, 50, 20)).toBe("ok");
    expect(stockLevel(50, 50, 20)).toBe("reorder");
    expect(stockLevel(20, 50, 20)).toBe("critical");
    expect(stockLevel(-1, 50, 20)).toBe("negative");
    expect(stockLevel(0, 0, 0)).toBe("ok");
  });
});

describe("productionByDay", () => {
  it("% of each aggregate = output ÷ (boulders hauled − waste)", () => {
    const day: DatedEntry[] = [
      e("f1", { type: "feed", date: "2026-12-05", materialCode: "BOULDERS", quantity: 100 }),
      e("w1", { type: "waste", date: "2026-12-05", materialCode: "FINES", quantity: 15 }),
      e("w2", { type: "production", date: "2026-12-05", materialCode: "FINES", quantity: 5 }),
      e("p1", { type: "production", date: "2026-12-05", materialCode: "G1", quantity: 48 }),
      e("p2", { type: "production", date: "2026-12-05", materialCode: "S1", quantity: 24 }),
      e("p3", { type: "production", date: "2026-12-06", materialCode: "G1", quantity: 10 }),
    ];
    const { codes, days, total } = productionByDay(
      dailyProduction(day, "2026-12-01", "2026-12-31"),
      dailyRaw(day, "2026-12-01", "2026-12-31"),
      (c) => c === "FINES",
    );
    expect(codes).toEqual(["G1", "S1"]);
    expect(days[0]).toMatchObject({
      date: "2026-12-05",
      hauled: 100,
      waste: 20,
      net: 80,
      outputs: [48, 24],
      percents: [60, 30],
      totalOutput: 72,
      totalPercent: 90,
    });
    // Nothing hauled that day: no percentage.
    expect(days[1].percents).toEqual([null, null]);
    expect(total).toMatchObject({ hauled: 100, waste: 20, outputs: [58, 24], percents: [72.5, 30] });
  });
});

describe("periodTotals", () => {
  it("adds up hauled, aggregate output and withdrawals, leaving out waste and reversed entries", () => {
    const list: DatedEntry[] = [
      e("a", { type: "feed", date: "2026-11-03", materialCode: "BOULDERS", quantity: 50 }),
      e("b", { type: "production", date: "2026-11-03", materialCode: "G1", quantity: 30 }),
      e("c", { type: "production", date: "2026-11-03", materialCode: "FINES", quantity: 5 }),
      e("d", { type: "issuance", date: "2026-11-04", materialCode: "G1", quantity: 12 }),
      e("x", { type: "issuance", date: "2026-11-05", materialCode: "G1", quantity: 99 }),
      e("r", { type: "reversal", date: "2026-11-06", reversedEntryId: "x", lines: [] }),
      e("z", { type: "feed", date: "2026-12-01", materialCode: "BOULDERS", quantity: 7 }),
    ];
    expect(periodTotals(list, "2026-11-01", "2026-11-30", (c) => c === "FINES")).toEqual({
      hauled: 50,
      output: 30,
      withdrawn: 12,
    });
  });
});
