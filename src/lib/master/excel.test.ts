import { describe, expect, it } from "vitest";
import { buildMasterWorkbook, readImportWorkbook, type ExportData } from "./excel";
import { emptyExisting, planImport } from "./importPlan";

const data: ExportData = {
  materials: [
    {
      code: "G1",
      name: "G1",
      type: "product",
      murReport: "aggregates",
      bucketCapacity: 1.5,
      unitWeight: 1.55,
      sellingPrice: 1200,
      reorderPoint: 100,
      criticalLevel: 0,
      active: true,
    },
    {
      code: "BASECOURSE",
      name: "Base Course",
      type: "blended",
      murReport: "aggregates",
      bucketCapacity: 1.6,
      unitWeight: 1.8,
      sellingPrice: 900,
      reorderPoint: 0,
      criticalLevel: 0,
      active: false,
    },
  ],
  materialCosts: new Map([["G1", 650]]),
  designMixes: [
    {
      code: "BC-A",
      name: "Base course A",
      outputMaterial: "BASECOURSE",
      components: [{ materialCode: "G1", percent: 100 }],
      active: true,
    },
  ],
  suppliers: [
    { code: "SUP1", name: "Rock Supply", contactPerson: "Ana", phone: "0917", address: "Rizal", active: true },
  ],
  operators: [{ code: "OP-JDC", name: "Juan Dela Cruz", active: true }],
  haulers: [{ code: "JMT", name: "JMT Trucking", contactPerson: "", phone: "", address: "", active: true }],
  trucks: [{ plateNumber: "ABC 1234", haulerCode: "JMT", bodyVolume: 12, active: true }],
  customers: [
    {
      code: "ACME",
      name: "Acme Builders",
      contactPerson: "",
      phone: "",
      address: "",
      tin: "123-456",
      creditTermsDays: 30,
      prices: { G1: 1150 },
      active: true,
    },
  ],
  openingBalances: [{ materialCode: "G1", quantity: 1250.5, asOfDate: "2026-12-31" }],
};

describe("Excel round trip", () => {
  it("exports the current data and imports it back unchanged", async () => {
    const buffer = await buildMasterWorkbook(data, { includeCosts: true });
    const { sheets, ignoredSheets } = await readImportWorkbook(buffer);
    expect(ignoredSheets).toEqual([]);

    const plan = planImport(sheets, emptyExisting(), { canSeeCosts: true, canSetOpeningBalances: true });
    expect(plan.errors).toEqual([]);
    expect(plan.materials.map((m) => m.record)).toEqual(data.materials);
    expect(plan.materialCosts.map((c) => c.record)).toEqual([{ code: "G1", standardCost: 650 }]);
    expect(plan.designMixes.map((m) => m.record)).toEqual(data.designMixes);
    expect(plan.suppliers.map((s) => s.record)).toEqual(data.suppliers);
    expect(plan.trucks.map((t) => t.record)).toEqual(data.trucks);
    expect(plan.operators.map((o) => o.record)).toEqual(data.operators);
    expect(plan.customers.map((c) => c.record)).toEqual(data.customers);
    expect(plan.openingBalances).toEqual(data.openingBalances);
  });

  it("leaves the cost column out for roles that can't see costs", async () => {
    const buffer = await buildMasterWorkbook(data, { includeCosts: false });
    const { sheets } = await readImportWorkbook(buffer);
    expect(Object.keys(sheets.materials?.[0] ?? {})).not.toContain("Standard Cost (PHP/cu.m)");
  });
});
