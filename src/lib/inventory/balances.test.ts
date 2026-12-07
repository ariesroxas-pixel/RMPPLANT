import { describe, expect, it } from "vitest";
import type { LedgerEntry } from "../ledger/entries";
import {
  addMonths,
  applyEntries,
  lastClosedInSequence,
  lateSyncs,
  monthEnd,
  monthsBetween,
  negativeStock,
  nextClosableMonth,
  periodCoveredLabel,
  reopenableMonth,
  reversedEntryIds,
  type DatedEntry,
} from "./balances";

const entry = (id: string, e: Partial<LedgerEntry> & { type: LedgerEntry["type"]; date: string }, recordedAt = 0) =>
  ({ id, entry: e as LedgerEntry, recordedAt }) as DatedEntry & { recordedAt: number };

describe("months", () => {
  it("knows month ends, including leap years", () => {
    expect(monthEnd("2026-12")).toBe("2026-12-31");
    expect(monthEnd("2028-02")).toBe("2028-02-29");
    expect(monthEnd("2026-02")).toBe("2026-02-28");
  });

  it("adds months across years", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2027-01", -1)).toBe("2026-12");
    expect(monthsBetween("2026-11", "2027-02")).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
  });

  it("labels the MUR period", () => {
    expect(periodCoveredLabel("2026-11")).toBe("November 1–30, 2026");
  });
});

describe("balances", () => {
  const entries = [
    entry("o", { type: "opening", date: "2026-11-30", materialCode: "BOULDERS", quantity: 100 }),
    entry("d", { type: "delivery", date: "2026-12-01", materialCode: "BOULDERS", quantity: 18 }),
    entry("f", { type: "feed", date: "2026-12-01", materialCode: "BOULDERS", quantity: 72 }),
    entry("a", { type: "adjustment", date: "2026-12-02", materialCode: "BOULDERS", quantity: -6 }),
  ];

  it("applies every entry type", () => {
    expect(applyEntries({}, entries)).toEqual({ BOULDERS: 40 });
    expect(applyEntries({ G1: 5 }, [])).toEqual({ G1: 5 });
  });

  it("a reversal cancels the original entry", () => {
    const reversal = entry("r", {
      type: "reversal",
      date: "2026-12-03",
      reversedEntryId: "f",
      lines: [{ materialCode: "BOULDERS", quantity: 72 }],
    } as Partial<LedgerEntry> & { type: "reversal"; date: string });
    expect(applyEntries({}, [...entries, reversal])).toEqual({ BOULDERS: 112 });
    expect(reversedEntryIds([...entries, reversal])).toEqual(new Set(["f"]));
  });
});

describe("flags", () => {
  it("flags materials that are below zero now, with the day it first happened", () => {
    const flags = negativeStock({ G1: 10 }, [
      entry("h1", { type: "hauling", date: "2026-12-02", materialCode: "G1", quantity: 12 }, 2),
      entry("p1", { type: "production", date: "2026-12-01", materialCode: "G1", quantity: 1 }, 1),
      entry("h2", { type: "hauling", date: "2026-12-03", materialCode: "S1", quantity: 5 }, 3),
    ]);
    expect(flags).toEqual([
      { materialCode: "G1", date: "2026-12-02", balance: -1 },
      { materialCode: "S1", date: "2026-12-03", balance: -5 },
    ]);
  });

  it("drops materials that went negative but have recovered", () => {
    const flags = negativeStock({}, [
      entry("h", { type: "hauling", date: "2026-12-01", materialCode: "G1", quantity: 5 }),
      entry("p", { type: "production", date: "2026-12-02", materialCode: "G1", quantity: 9 }),
    ]);
    expect(flags).toEqual([]);
  });

  it("flags entries synced a day or more after they were typed", () => {
    const hour = 3_600_000;
    const late = lateSyncs([
      { ...entry("x", { type: "delivery", date: "2026-12-01" }), typedAt: 0, recordedAt: 30 * hour },
      { ...entry("y", { type: "delivery", date: "2026-12-01" }), typedAt: 0, recordedAt: 2 * hour },
    ]);
    expect(late).toEqual([{ id: "x", type: "delivery", date: "2026-12-01", hoursLate: 30 }]);
  });
});

describe("period closing order", () => {
  it("closes months in sequence, only after they have ended", () => {
    expect(nextClosableMonth("2026-10", [], "2026-12")).toBe("2026-10");
    expect(nextClosableMonth("2026-10", [{ month: "2026-10", status: "closed" }], "2026-12")).toBe("2026-11");
    const both = [
      { month: "2026-10", status: "closed" as const },
      { month: "2026-11", status: "closed" as const },
    ];
    expect(nextClosableMonth("2026-10", both, "2026-12")).toBeNull();
    expect(nextClosableMonth(null, [], "2026-12")).toBeNull();
  });

  it("reopens only the latest closed month and finds the closed sequence", () => {
    const periods = [
      { month: "2026-10", status: "closed" as const },
      { month: "2026-11", status: "closed" as const },
      { month: "2026-09", status: "open" as const },
    ];
    expect(reopenableMonth(periods)).toBe("2026-11");
    expect(lastClosedInSequence("2026-10", periods)).toBe("2026-11");
    expect(lastClosedInSequence("2026-09", periods)).toBeNull();
  });
});
