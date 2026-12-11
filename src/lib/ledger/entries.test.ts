import { describe, expect, it } from "vitest";
import type { DesignMix, Material, Truck } from "../master/schemas";
import {
  EntryError,
  blendingInput,
  buildBlending,
  buildDelivery,
  buildHauling,
  buildLoaderEntry,
  buildWaste,
  deliveryInput,
  buildIssuance,
  buildTonnesProduction,
  issuanceInput,
  tonnesInput,
  duplicateQdrNumbers,
  haulingInput,
  ledgerDeltas,
  loaderInput,
  normalizeQdr,
  AGGREGATE_SLOTS,
  BOULDER_SLOTS,
  aggregateFormInput,
  boulderFormInput,
  buildAggregateForm,
  buildBoulderForm,
  buildWithdrawalSlip,
  describeVolume,
  slipMeasure,
  canMeasure,
  withdrawalSlipInput,
} from "./entries";

const TODAY = "2026-12-01";

const m = (code: string, type: Material["type"], bucketCapacity: number, unitWeight: number): Material => ({
  code,
  name: code,
  type,
  murReport: type === "raw" ? "boulders" : "aggregates",
  bucketCapacity,
  unitWeight,
  sellingPrice: 0,
  reorderPoint: 0,
  criticalLevel: 0,
  active: true,
});

const materials = new Map(
  [
    m("BOULDERS", "raw", 1.8, 1.6),
    m("G1", "product", 1.5, 1.55),
    m("AGG-34", "product", 1.5, 1.55),
    m("S1", "product", 1.4, 1.6),
    m("WASTE", "byproduct", 1.5, 1.6),
    m("BASECOURSE", "blended", 1.6, 1.8),
  ].map((x) => [x.code, x]),
);

const mix: DesignMix = {
  code: "BC-STD",
  name: "Standard",
  outputMaterial: "BASECOURSE",
  components: [
    { materialCode: "G1", percent: 30 },
    { materialCode: "AGG-34", percent: 25 },
    { materialCode: "S1", percent: 25 },
    { materialCode: "WASTE", percent: 20 },
  ],
  active: true,
};
const mixes = new Map([[mix.code, mix]]);

const truck: Truck = { plateNumber: "SMP 1001", haulerCode: "SAMPLE-HAUL", bodyVolume: 12, active: true };
const trucks = new Map([["SMP1001", truck]]);

describe("inputs", () => {
  it("normalizes Q.DR# and plate numbers", () => {
    const input = deliveryInput(TODAY).parse({
      date: TODAY,
      poNumber: " po 1 ",
      supplierCode: "SUP",
      qdrNumber: "  qdr  012345 ",
      plateNumber: "abc  1234",
      materialCode: "BOULDERS",
      volumeMethod: "measure",
      length: 6,
      width: 2.5,
      height: 1.2,
    });
    expect(input.qdrNumber).toBe("QDR 012345");
    expect(input.plateNumber).toBe("ABC 1234");
    expect(input.remarks).toBe("");
    expect(normalizeQdr("a-1")).toBe("A-1");
  });

  it("rejects future dates and missing Q.DR#", () => {
    const base = {
      poNumber: "P1",
      supplierCode: "S",
      plateNumber: "X1",
      materialCode: "BOULDERS",
      volumeMethod: "measure",
      length: 1,
      width: 1,
      height: 1,
    };
    expect(deliveryInput(TODAY).safeParse({ ...base, date: "2026-12-02", qdrNumber: "1" }).success).toBe(false);
    expect(deliveryInput(TODAY).safeParse({ ...base, date: TODAY, qdrNumber: "  " }).success).toBe(false);
  });

  it("requires a positive number of buckets", () => {
    const base = { date: TODAY, operatorCode: "OP1", materialCode: "G1" };
    expect(loaderInput(TODAY).safeParse({ ...base, buckets: 0 }).success).toBe(false);
    expect(loaderInput(TODAY).safeParse({ ...base, buckets: 12.5 }).success).toBe(true);
  });
});

describe("loader bucket form", () => {
  it("converts buckets to cu.m with the material's bucket capacity and keeps the factors", () => {
    const input = loaderInput(TODAY).parse({ date: TODAY, operatorCode: "OP1", materialCode: "BOULDERS", buckets: 40 });
    const feed = buildLoaderEntry("feed", input, materials);
    expect(feed).toMatchObject({ type: "feed", quantity: 72, bucketCapacity: 1.8, unitWeight: 1.6 });
    expect(ledgerDeltas(feed)).toEqual([{ materialCode: "BOULDERS", quantity: -72 }]);
  });

  it("only allows raw materials for feed and products for production", () => {
    const input = loaderInput(TODAY).parse({ date: TODAY, operatorCode: "OP1", materialCode: "G1", buckets: 5 });
    expect(() => buildLoaderEntry("feed", input, materials)).toThrow(EntryError);
    expect(buildLoaderEntry("production", input, materials).quantity).toBe(7.5);
    const base = { ...input, materialCode: "BASECOURSE" };
    expect(() => buildLoaderEntry("production", base, materials)).toThrow("can't be used for production");
  });

  it("records waste as an estimate", () => {
    const waste = buildWaste(
      { date: TODAY, operatorCode: "", materialCode: "WASTE", quantity: 6.5, remarks: "" },
      materials,
    );
    expect(waste.estimated).toBe(true);
    expect(ledgerDeltas(waste)).toEqual([{ materialCode: "WASTE", quantity: 6.5 }]);
  });
});

describe("blending", () => {
  it("splits the base course produced over the mix components by volume", () => {
    const input = blendingInput(TODAY).parse({ date: TODAY, operatorCode: "OP1", mixCode: "BC-STD", buckets: 25 });
    const entry = buildBlending(input, materials, mixes);
    expect(entry.quantity).toBe(40); // 25 × 1.6
    expect(entry.components).toEqual([
      { materialCode: "G1", percent: 30, quantity: 12 },
      { materialCode: "AGG-34", percent: 25, quantity: 10 },
      { materialCode: "S1", percent: 25, quantity: 10 },
      { materialCode: "WASTE", percent: 20, quantity: 8 },
    ]);
    const deltas = ledgerDeltas(entry);
    expect(deltas.at(-1)).toEqual({ materialCode: "BASECOURSE", quantity: 40 });
    expect(deltas.slice(0, -1).reduce((sum, d) => sum + d.quantity, 0)).toBe(-40);
  });

  it("balances inputs and output exactly even with thirds", () => {
    const thirds: DesignMix = {
      ...mix,
      code: "BC-3",
      components: [
        { materialCode: "G1", percent: 33.333 },
        { materialCode: "S1", percent: 33.333 },
        { materialCode: "WASTE", percent: 33.334 },
      ],
    };
    const input = blendingInput(TODAY).parse({ date: TODAY, operatorCode: "OP1", mixCode: "BC-3", buckets: 7 });
    const entry = buildBlending(input, materials, new Map([["BC-3", thirds]]));
    const total = entry.components.reduce((sum, c) => sum + c.quantity, 0);
    expect(Math.round(total * 1000) / 1000).toBe(entry.quantity);
  });

  it("refuses inactive mixes", () => {
    const input = blendingInput(TODAY).parse({ date: TODAY, operatorCode: "OP1", mixCode: "BC-OLD", buckets: 1 });
    expect(() =>
      buildBlending(input, materials, new Map([["BC-OLD", { ...mix, code: "BC-OLD", active: false }]])),
    ).toThrow("active design mix");
  });
});

describe("hauling", () => {
  const base = {
    date: TODAY,
    customerCode: "SAMPLE-BUILD",
    customerPo: "PO-77",
    qdrNumber: "88001",
    truckId: "SMP1001",
    materialCode: "G1",
  };

  it("uses the truck body volume without a weighbridge ticket", () => {
    const entry = buildHauling(haulingInput(TODAY).parse({ ...base, weighbridgeTons: null }), materials, trucks);
    expect(entry).toMatchObject({ quantity: 12, basis: "truck-volume", variance: 0, haulerCode: "SAMPLE-HAUL" });
    expect(ledgerDeltas(entry)).toEqual([{ materialCode: "G1", quantity: -12 }]);
  });

  it("uses weighbridge tons ÷ unit weight when entered, keeping the variance", () => {
    const entry = buildHauling(haulingInput(TODAY).parse({ ...base, weighbridgeTons: 19.53 }), materials, trucks);
    expect(entry).toMatchObject({ quantity: 12.6, basis: "weighbridge", truckVolume: 12, variance: 0.6 });
  });

  it("doesn't haul raw materials or use unknown trucks", () => {
    const input = haulingInput(TODAY).parse({ ...base, weighbridgeTons: null });
    expect(() => buildHauling({ ...input, materialCode: "BOULDERS" }, materials, trucks)).toThrow(EntryError);
    expect(() => buildHauling({ ...input, truckId: "NOPE" }, materials, trucks)).toThrow("active truck");
  });
});

describe("Mobile Automation and withdrawals", () => {
  it("converts tonnes to cu.m with the unit weight", () => {
    const g1 = [...materials.values()].find((m) => m.type === "product")!;
    const entry = buildTonnesProduction(
      tonnesInput(TODAY).parse({ date: TODAY, operatorCode: "OP", materialCode: g1.code, tons: 24 }),
      materials,
    );
    expect(entry).toMatchObject({ method: "tonnes", tons: 24, buckets: null });
    expect(entry.quantity).toBeCloseTo(24 / g1.unitWeight!, 3);
  });

  it("issues part of an RS line, in tons or cu.m, never more than what's left", () => {
    const g1 = [...materials.values()].find((m) => m.type === "product")!;
    const rs = {
      id: "r1",
      docType: "RS" as const,
      docNumber: "RS-1",
      unitCode: "BATCHING",
      status: "open",
      lines: [
        { materialCode: g1.code, unit: "cu.m" as const, quantity: 20, description: "" },
        { materialCode: g1.code, unit: "ton" as const, quantity: 16, description: "" },
      ],
    };
    const input = (qty: number) => issuanceInput(TODAY).parse({ date: TODAY, issuedQty: qty });
    expect(buildIssuance(input(12), rs, 0, 20, materials).quantity).toBe(12);
    const tons = buildIssuance(input(g1.unitWeight! * 5), rs, 1, 16, materials);
    expect(tons.quantity).toBeCloseTo(5, 3);
    expect(ledgerDeltas(tons)).toEqual([{ materialCode: g1.code, quantity: -tons.quantity }]);
    expect(() => buildIssuance(input(9), rs, 0, 8, materials)).toThrow(/Only 8/);
    expect(() => buildIssuance(input(1), { ...rs, status: "closed" }, 0, 8, materials)).toThrow(/closed/);
  });
});

describe("deliveries and duplicates", () => {
  it("adds raw material to stock", () => {
    const entry = buildDelivery(
      deliveryInput(TODAY).parse({
        date: TODAY,
        poNumber: "P1",
        supplierCode: "S",
        qdrNumber: "1",
        plateNumber: "X",
        materialCode: "BOULDERS",
        volumeMethod: "measure",
        length: 6,
        width: 2.5,
        height: 1.2,
      }),
      materials,
    );
    expect(entry).toMatchObject({ volumeMethod: "measure", length: 6, quantity: 18 });
    expect(ledgerDeltas(entry)).toEqual([{ materialCode: "BOULDERS", quantity: 18 }]);
  });

  it("weighbridge: (loaded − empty) ÷ unit weight; incomplete numbers are refused", () => {
    const base = {
      date: TODAY,
      poNumber: "P1",
      supplierCode: "S",
      qdrNumber: "2",
      plateNumber: "X",
      materialCode: "BOULDERS",
      volumeMethod: "weighbridge",
      emptyWeight: 10,
      loadedWeight: 38.8,
    };
    const entry = buildDelivery(deliveryInput(TODAY).parse(base), materials);
    expect(entry).toMatchObject({ netWeight: 28.8, unitWeight: 1.6, quantity: 18 });
    expect(describeVolume(entry)).toBe("WB 38.8 − 10 = 28.8 t");
    expect(deliveryInput(TODAY).safeParse({ ...base, loadedWeight: 9 }).success).toBe(false);
    expect(deliveryInput(TODAY).safeParse({ ...base, emptyWeight: null }).success).toBe(false);
    expect(deliveryInput(TODAY).safeParse({ ...base, volumeMethod: "measure", length: 2 }).success).toBe(false);
    const noWeight = new Map(materials);
    noWeight.set("BOULDERS", { ...materials.get("BOULDERS")!, unitWeight: null });
    expect(() => buildDelivery(deliveryInput(TODAY).parse(base), noWeight)).toThrow(/no unit weight/);
  });

  it("finds Q.DR# numbers used more than once", () => {
    expect(duplicateQdrNumbers([{ qdrNumber: "1" }, { qdrNumber: "2" }, { qdrNumber: "1" }, {}])).toEqual(
      new Set(["1"]),
    );
  });
});

describe("coded forms", () => {
  it("hour slots follow the printed forms", () => {
    expect(BOULDER_SLOTS[0]).toEqual({ key: "07", label: "7:00am - 8:00am" });
    expect(BOULDER_SLOTS[5].label).toBe("12:00pm - 1:00pm");
    expect(BOULDER_SLOTS[23].label).toBe("6:00am - 7:00am");
    expect(AGGREGATE_SLOTS[0].key).toBe("08");
    expect(AGGREGATE_SLOTS[16].label).toBe("12:00am - 1:00am");
  });

  it("F-PR-3.3: totals the hourly buckets into one crusher-feed entry", () => {
    const input = boulderFormInput(TODAY).parse({
      formNumber: " lbb 12 ",
      date: TODAY,
      operatorCode: "OP",
      materialCode: "BOULDERS",
      measure: "buckets",
      hours: [
        { slot: "07", value: 6, note: "" },
        { slot: "08", value: 0, note: "" },
        { slot: "09", value: 4.5, note: "Breakdown" },
      ],
    });
    const entry = buildBoulderForm(input, materials);
    expect(entry).toMatchObject({ type: "feed", formNumber: "LBB 12", buckets: 10.5, quantity: 18.9 });
    expect(entry.hours).toEqual([
      { slot: "07", buckets: 6, note: "" },
      { slot: "09", buckets: 4.5, note: "Breakdown" },
    ]);
    const empty = { ...input, hours: [{ slot: "07", value: 0, note: "" }] };
    expect(boulderFormInput(TODAY).safeParse(empty).success).toBe(false);
    const auto = boulderFormInput(TODAY).parse({ ...input, formNumber: "" });
    expect(buildBoulderForm(auto, materials).formNumber).toBe("");
  });

  it("F-PR-3.4: one production entry per material with buckets", () => {
    const input = aggregateFormInput(TODAY).parse({
      formNumber: "LBA-7",
      date: TODAY,
      operatorCode: "OP",
      measure: "buckets",
      hours: [
        { slot: "08", counts: { G1: 3, S1: 0 }, note: "" },
        { slot: "09", counts: { G1: 2, S1: 4 }, note: "rain" },
      ],
    });
    const entries = buildAggregateForm(input, materials);
    expect(entries.map((e) => [e.materialCode, e.buckets, e.quantity])).toEqual([
      ["G1", 5, 7.5],
      ["S1", 4, 5.6],
    ]);
    expect(entries[1].hours).toEqual([{ slot: "09", buckets: 4, note: "rain" }]);
    expect(entries[0].formGroup).toBeUndefined();
    const auto = buildAggregateForm({ ...input, formNumber: "" }, materials, "grp-1");
    expect(auto.map((e) => [e.formNumber, e.formGroup])).toEqual([
      ["", "grp-1"],
      ["", "grp-1"],
    ]);
    expect(() =>
      buildAggregateForm({ ...input, hours: [{ slot: "08", counts: { BOULDERS: 2 }, note: "" }] }, materials),
    ).toThrow(EntryError);
  });

  it("F-IM-2.1b by weighbridge: net tonnes off a ton line, net ÷ unit weight out of stock", () => {
    const rs = {
      id: "r1",
      docType: "RS" as const,
      docNumber: "RS-1",
      unitCode: "BATCHING",
      status: "open",
      lines: [
        { materialCode: "S1", unit: "cu.m" as const, quantity: 20, description: "" },
        { materialCode: "S1", unit: "ton" as const, quantity: 16, description: "" },
      ],
    };
    const input = withdrawalSlipInput(TODAY).parse({
      slipNumber: "rmp-05701",
      date: TODAY,
      volumeMethod: "weighbridge",
      emptyWeight: 12,
      loadedWeight: 20,
    });
    const cum = buildWithdrawalSlip(input, rs, 0, 20, materials);
    expect(cum).toMatchObject({
      slipNumber: "RMP-05701",
      volumeMethod: "weighbridge",
      netWeight: 8,
      method: "tonnes",
      tons: 8,
      unitWeight: 1.6,
      quantity: 5,
      issuedQty: 5,
    });
    const ton = buildWithdrawalSlip(input, rs, 1, 16, materials);
    expect(ton).toMatchObject({ unit: "ton", issuedQty: 8, quantity: 5 });
    expect(() => buildWithdrawalSlip(input, rs, 0, 4, materials)).toThrow(/Only 4/);
    expect(withdrawalSlipInput(TODAY).parse({ ...input, slipNumber: "" }).slipNumber).toBe("");
  });

  it("the encoder chooses buckets or tonnes; a missing factor is refused", () => {
    const tonnes = buildBoulderForm(
      boulderFormInput(TODAY).parse({
        formNumber: "LBB-T",
        date: TODAY,
        operatorCode: "OP",
        materialCode: "BOULDERS",
        measure: "tonnes",
        hours: [
          { slot: "07", value: 9.6, note: "" },
          { slot: "08", value: 6.4, note: "" },
        ],
      }),
      materials,
    );
    expect(tonnes).toMatchObject({ method: "tonnes", tons: 16, buckets: null, unitWeight: 1.6, quantity: 10 });
    expect(tonnes.hours).toEqual([
      { slot: "07", tons: 9.6, note: "" },
      { slot: "08", tons: 6.4, note: "" },
    ]);

    const noWeight = new Map(materials);
    noWeight.set("S1", { ...materials.get("S1")!, unitWeight: null });
    const lba = aggregateFormInput(TODAY).parse({
      formNumber: "LBA-T",
      date: TODAY,
      operatorCode: "OP",
      measure: "tonnes",
      hours: [{ slot: "08", counts: { S1: 3 }, note: "" }],
    });
    expect(() => buildAggregateForm(lba, noWeight)).toThrow(/S1 has no unit weight/);
    const inBuckets = buildAggregateForm({ ...lba, measure: "buckets" }, noWeight);
    expect(inBuckets[0]).toMatchObject({ buckets: 3, quantity: 4.2, unitWeight: null });
    expect(canMeasure(noWeight.get("S1")!, "tonnes")).toBe(false);
    expect(canMeasure(noWeight.get("S1")!, "buckets")).toBe(true);
  });

  it("F-IM-2.1b by L × W × H: cu.m of the truck body; a ton line converts with the unit weight", () => {
    const rs = {
      id: "r1",
      docType: "RS" as const,
      docNumber: "RS-1",
      unitCode: "BATCHING",
      status: "open",
      lines: [
        { materialCode: "S1", unit: "cu.m" as const, quantity: 20, description: "" },
        { materialCode: "S1", unit: "ton" as const, quantity: 16, description: "" },
      ],
    };
    const input = withdrawalSlipInput(TODAY).parse({
      date: TODAY,
      volumeMethod: "measure",
      length: 2,
      width: 1.5,
      height: 1.4,
    });
    const cum = buildWithdrawalSlip(input, rs, 0, 20, materials);
    expect(cum).toMatchObject({ volumeMethod: "measure", length: 2, quantity: 4.2, issuedQty: 4.2 });
    expect(cum.unitWeight).toBeUndefined();
    expect(cum.method).toBeUndefined();
    expect(slipMeasure(cum)).toBe("2 × 1.5 × 1.4 m");
    const ton = buildWithdrawalSlip(input, rs, 1, 16, materials);
    expect(ton).toMatchObject({ unit: "ton", quantity: 4.2, issuedQty: 6.72, unitWeight: 1.6 });
    const noWeight = new Map(materials);
    noWeight.set("S1", { ...materials.get("S1")!, unitWeight: null });
    expect(() => buildWithdrawalSlip(input, rs, 1, 16, noWeight)).toThrow(/no unit weight/);
    expect(withdrawalSlipInput(TODAY).safeParse({ ...input, height: null }).success).toBe(false);
  });
});
