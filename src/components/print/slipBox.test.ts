import { describe, expect, it } from "vitest";
import { slipBox } from "./WithdrawalSlipSheet";

describe("slipBox", () => {
  it("ticks the box from the material code first", () => {
    expect(slipBox("G1", "Gravel 1 inch")).toBe("G-1");
    expect(slipBox("G-1", "")).toBe("G-1");
    expect(slipBox("S1", "S-1 sand 3/4 mix")).toBe("S-1");
    expect(slipBox("AGG-34", "Aggregates")).toBe("G 3/4");
    expect(slipBox("G38", "")).toBe("G 3/8");
  });

  it("uses the name only when exactly one box matches", () => {
    expect(slipBox("X9", 'Gravel ¾"')).toBe("G 3/4");
    expect(slipBox("X9", "Gravel ⅜")).toBe("G 3/8");
    expect(slipBox("X9", "1/2 - 3/4 Mixed")).toBe("G 3/4");
    expect(slipBox("MIX", "S-1 sand 3/4 mix")).toBeNull();
    expect(slipBox("BLD", "Boulders")).toBe("Boulders");
  });

  it("does not tick look-alikes", () => {
    expect(slipBox("G1-A", "Gravel 1A")).toBeNull();
    expect(slipBox("G15", "G-1.5 gravel")).toBeNull();
    expect(slipBox("BF", "Backfill")).toBeNull();
    expect(slipBox("FLR", "Filler")).toBeNull();
    expect(slipBox("G10", "Gravel")).toBeNull();
  });
});
