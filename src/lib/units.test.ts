import { describe, expect, it } from "vitest";
import { bucketsToCubicMeters, cubicMetersToTons, haulQuantity, roundQty, tonsToCubicMeters } from "./units";

describe("roundQty", () => {
  it("rounds to 3 decimals by default", () => {
    expect(roundQty(1.23456)).toBe(1.235);
    expect(roundQty(0.1 + 0.2)).toBe(0.3);
  });

  it("rounds negative values symmetrically", () => {
    expect(roundQty(-1.2345)).toBe(-1.235);
  });
});

describe("bucketsToCubicMeters", () => {
  it("multiplies buckets by bucket capacity", () => {
    expect(bucketsToCubicMeters(12, 1.5)).toBe(18);
    expect(bucketsToCubicMeters(7, 1.15)).toBe(8.05);
  });

  it("allows zero buckets", () => {
    expect(bucketsToCubicMeters(0, 1.5)).toBe(0);
  });

  it("rejects negative buckets and non-positive capacity", () => {
    expect(() => bucketsToCubicMeters(-1, 1.5)).toThrow(RangeError);
    expect(() => bucketsToCubicMeters(3, 0)).toThrow(RangeError);
    expect(() => bucketsToCubicMeters(Number.NaN, 1.5)).toThrow(RangeError);
  });
});

describe("tons ↔ cubic meters", () => {
  it("converts using unit weight", () => {
    expect(cubicMetersToTons(10, 1.6)).toBe(16);
    expect(tonsToCubicMeters(16, 1.6)).toBe(10);
    expect(tonsToCubicMeters(25, 1.52)).toBe(16.447);
  });

  it("rejects a zero unit weight", () => {
    expect(() => tonsToCubicMeters(10, 0)).toThrow(RangeError);
  });
});

describe("haulQuantity", () => {
  it("uses truck body volume when there is no weighbridge ticket", () => {
    expect(haulQuantity({ truckBodyVolume: 12, unitWeight: 1.6 })).toEqual({
      cubicMeters: 12,
      basis: "truck-volume",
      truckVolume: 12,
      variance: 0,
    });
  });

  it("uses weighbridge tons ÷ unit weight when a ticket is entered", () => {
    expect(haulQuantity({ truckBodyVolume: 12, unitWeight: 1.6, weighbridgeTons: 20 })).toEqual({
      cubicMeters: 12.5,
      basis: "weighbridge",
      truckVolume: 12,
      variance: 0.5,
    });
  });

  it("reports an under-filled truck as negative variance", () => {
    expect(haulQuantity({ truckBodyVolume: 12, unitWeight: 1.6, weighbridgeTons: 17.6 }).variance).toBe(-1);
  });
});
