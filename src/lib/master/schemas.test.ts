import { describe, expect, it } from "vitest";
import {
  customerSchema,
  designMixSchema,
  isoDate,
  materialSchema,
  openingBalanceSchema,
  plateId,
  suggestCode,
  truckSchema,
} from "./schemas";

const material = {
  code: "agg-34",
  name: '3/4" Aggregate',
  type: "product",
  murReport: "aggregates",
  bucketCapacity: 1.5,
  unitWeight: 1.55,
  sellingPrice: 1200,
  reorderPoint: 100,
  active: true,
};

describe("codes", () => {
  it("suggests a code from a name", () => {
    expect(suggestCode("ABC Trucking, Inc.")).toBe("ABC-TRUCKING-INC");
    expect(suggestCode("  Sand 1 ")).toBe("SAND-1");
  });

  it("upper-cases codes and rejects characters codes can't use", () => {
    expect(materialSchema.parse(material).code).toBe("AGG-34");
    expect(materialSchema.safeParse({ ...material, code: '3/4"' }).success).toBe(false);
  });
});

describe("materialSchema", () => {
  it("requires positive conversion factors", () => {
    expect(materialSchema.safeParse({ ...material, bucketCapacity: 0 }).success).toBe(false);
    expect(materialSchema.safeParse({ ...material, unitWeight: -1 }).success).toBe(false);
  });

  it("rejects unknown types", () => {
    expect(materialSchema.safeParse({ ...material, type: "finished" }).success).toBe(false);
  });
});

describe("designMixSchema", () => {
  const mix = {
    code: "BC-A",
    name: "Base course A",
    outputMaterial: "BASECOURSE",
    components: [
      { materialCode: "G1", percent: 30 },
      { materialCode: "AGG-34", percent: 25 },
      { materialCode: "S1", percent: 25 },
      { materialCode: "WASTE", percent: 20 },
    ],
    active: true,
  };

  it("accepts percentages that add up to 100", () => {
    expect(designMixSchema.safeParse(mix).success).toBe(true);
  });

  it("rejects percentages that don't add up to 100", () => {
    const result = designMixSchema.safeParse({ ...mix, components: mix.components.slice(0, 3) });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain("add up to 100 (now 80)");
  });

  it("allows decimal percentages within tolerance", () => {
    const thirds = [
      { materialCode: "G1", percent: 33.333 },
      { materialCode: "S1", percent: 33.333 },
      { materialCode: "WASTE", percent: 33.334 },
    ];
    expect(designMixSchema.safeParse({ ...mix, components: thirds }).success).toBe(true);
  });

  it("rejects a material listed twice", () => {
    const twice = [
      { materialCode: "G1", percent: 50 },
      { materialCode: "G1", percent: 50 },
    ];
    expect(designMixSchema.safeParse({ ...mix, components: twice }).success).toBe(false);
  });
});

describe("truckSchema", () => {
  it("normalizes plate numbers", () => {
    const truck = truckSchema.parse({ plateNumber: " abc  1234 ", haulerCode: "jmt", bodyVolume: 12, active: true });
    expect(truck.plateNumber).toBe("ABC 1234");
    expect(truck.haulerCode).toBe("JMT");
    expect(plateId("ABC-1234")).toBe("ABC1234");
  });
});

describe("customerSchema", () => {
  it("defaults prices and validates credit terms", () => {
    const base = { code: "C1", name: "Client", creditTermsDays: 30, active: true };
    expect(customerSchema.parse(base).prices).toEqual({});
    expect(customerSchema.safeParse({ ...base, creditTermsDays: 7.5 }).success).toBe(false);
    expect(customerSchema.safeParse({ ...base, prices: { G1: -5 } }).success).toBe(false);
  });
});

describe("dates and opening balances", () => {
  it("accepts real dates only", () => {
    expect(isoDate.safeParse("2026-12-31").success).toBe(true);
    expect(isoDate.safeParse("2026-02-30").success).toBe(false);
    expect(isoDate.safeParse("31/12/2026").success).toBe(false);
  });

  it("allows a zero opening balance but not a negative one", () => {
    expect(openingBalanceSchema.safeParse({ materialCode: "G1", quantity: 0, asOfDate: "2026-12-31" }).success).toBe(
      true,
    );
    expect(openingBalanceSchema.safeParse({ materialCode: "G1", quantity: -1, asOfDate: "2026-12-31" }).success).toBe(
      false,
    );
  });
});
