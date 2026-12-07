import { describe, expect, it } from "vitest";
import { emptyExisting, planImport, planSize, type ExistingData, type SheetRows } from "./importPlan";
import type { Material } from "./schemas";

const OPTIONS = { canSeeCosts: true, canSetOpeningBalances: true };

const materialRows: SheetRows = [
  {
    Code: "g1",
    Name: "G1",
    Type: "Product",
    "MUR Report": "MUR — Aggregates",
    "Bucket Capacity (cu.m)": 1.5,
    "Unit Weight (t/cu.m)": 1.55,
    "Standard Cost (PHP/cu.m)": "₱ 650.50",
    "Selling Price (PHP/cu.m)": "1,200",
    "Reorder Point (cu.m)": 100,
    Active: "Yes",
  },
  {
    Code: "WASTE",
    Name: "Waste / Fines",
    Type: "by-product",
    "MUR Report": "aggregates",
    "Bucket Capacity (cu.m)": 1.5,
    "Unit Weight (t/cu.m)": 1.6,
    "Selling Price (PHP/cu.m)": 0,
    "Reorder Point (cu.m)": 0,
  },
  {
    Code: "BASECOURSE",
    Name: "Base Course",
    Type: "blended",
    "MUR Report": "aggregates",
    "Bucket Capacity (cu.m)": 1.6,
    "Unit Weight (t/cu.m)": 1.8,
    "Selling Price (PHP/cu.m)": 900,
    "Reorder Point (cu.m)": 50,
  },
  {
    Code: "BOULDERS",
    Name: "Boulders",
    Type: "raw",
    "MUR Report": "boulders",
    "Bucket Capacity (cu.m)": 1.8,
    "Unit Weight (t/cu.m)": 1.6,
    "Selling Price (PHP/cu.m)": 0,
    "Reorder Point (cu.m)": 200,
  },
];

describe("planImport — materials", () => {
  it("creates new materials, parsing peso amounts, aliases and blank Active", () => {
    const plan = planImport({ materials: materialRows }, emptyExisting(), OPTIONS);
    expect(plan.errors).toEqual([]);
    expect(plan.materials).toHaveLength(4);
    const g1 = plan.materials[0].record;
    expect(g1).toMatchObject({ code: "G1", type: "product", murReport: "aggregates", sellingPrice: 1200 });
    expect(plan.materials[1].record).toMatchObject({ type: "byproduct", active: true });
    expect(plan.materialCosts).toEqual([{ record: { code: "G1", standardCost: 650.5 }, before: null }]);
  });

  it("reports unchanged rows and real updates", () => {
    const first = planImport({ materials: materialRows }, emptyExisting(), OPTIONS);
    const existing: ExistingData = emptyExisting();
    for (const { record } of first.materials) existing.materials.set(record.code, record);
    existing.materialCosts.set("G1", 650.5);

    const edited = materialRows.map((row) => (row.Code === "WASTE" ? { ...row, "Unit Weight (t/cu.m)": 1.65 } : row));
    const plan = planImport({ materials: edited }, existing, OPTIONS);
    expect(plan.errors).toEqual([]);
    expect(plan.unchanged).toBe(3);
    expect(plan.materials).toHaveLength(1);
    expect(plan.materials[0].before?.unitWeight).toBe(1.6);
    expect(plan.materials[0].record.unitWeight).toBe(1.65);
    expect(plan.materialCosts).toEqual([]);
  });

  it("gives row-numbered errors and skips blank rows without shifting numbers", () => {
    const rows: SheetRows = [
      materialRows[0],
      {},
      { ...materialRows[1], "Unit Weight (t/cu.m)": "heavy" },
      materialRows[0],
    ];
    const plan = planImport({ materials: rows }, emptyExisting(), OPTIONS);
    expect(plan.errors).toEqual(
      expect.arrayContaining([
        { sheet: "Materials", row: 4, message: 'Unit Weight (t/cu.m): "heavy" is not a number.' },
        { sheet: "Materials", row: 5, message: "Material G1 is already on row 2." },
      ]),
    );
  });

  it("reports an unreadable cell once, not again as a validation error", () => {
    const rows: SheetRows = [{ ...materialRows[0], "Bucket Capacity (cu.m)": "two" }];
    const plan = planImport({ materials: rows }, emptyExisting(), OPTIONS);
    expect(plan.errors).toEqual([
      { sheet: "Materials", row: 2, message: 'Bucket Capacity (cu.m): "two" is not a number.' },
    ]);
  });

  it("refuses standard costs from users who can't see costs", () => {
    const plan = planImport({ materials: materialRows }, emptyExisting(), { ...OPTIONS, canSeeCosts: false });
    expect(plan.errors).toContainEqual({ sheet: "Materials", row: 2, message: "You can't set standard costs." });
  });
});

describe("planImport — references between sheets", () => {
  it("checks truck haulers, from the database or the same file", () => {
    const plan = planImport(
      {
        haulers: [{ Code: "JMT", Name: "JMT Trucking" }],
        trucks: [
          { "Plate Number": "abc 1234", "Hauler Code": "jmt", "Body Volume (cu.m)": 12 },
          { "Plate Number": "XYZ-999", "Hauler Code": "NOPE", "Body Volume (cu.m)": 10 },
        ],
      },
      emptyExisting(),
      OPTIONS,
    );
    expect(plan.trucks.map((t) => t.record.plateNumber)).toEqual(["ABC 1234"]);
    expect(plan.errors).toEqual([{ sheet: "Trucks", row: 3, message: "Hauler NOPE doesn't exist." }]);
  });

  it("validates design mixes against materials and the 100% total", () => {
    const products = ["AGG-34", "S1"].map((code) => ({
      ...materialRows[0],
      Code: code,
      Name: code,
      "Standard Cost (PHP/cu.m)": null,
    }));
    const mix = (code: string, percent: number, material = "G1") => ({
      "Mix Code": code,
      "Mix Name": "Base course A",
      "Output Material": "BASECOURSE",
      "Component Material": material,
      "Percent (by volume)": percent,
    });
    const plan = planImport(
      {
        materials: [...materialRows, ...products],
        designMixes: [
          mix("BC-A", 30),
          mix("BC-A", 25, "AGG-34"),
          mix("BC-A", 25, "S1"),
          mix("BC-A", 20, "WASTE"),
          mix("BC-B", 60),
          mix("BC-B", 40, "BOULDERS"),
          mix("BC-C", 50),
        ],
      },
      emptyExisting(),
      OPTIONS,
    );
    expect(plan.designMixes.map((m) => m.record.code)).toEqual(["BC-A"]);
    expect(plan.designMixes[0].record.components).toHaveLength(4);
    expect(plan.errors).toEqual([
      { sheet: "Design Mixes", row: 6, message: "Component BOULDERS must be an existing product or by-product." },
      { sheet: "Design Mixes", row: 8, message: "Percentages must add up to 100 (now 50)." },
    ]);
  });

  it("refuses to change the recipe of an existing mix", () => {
    const existing = emptyExisting();
    const plan0 = planImport({ materials: materialRows }, existing, OPTIONS);
    for (const { record } of plan0.materials) existing.materials.set(record.code, record);
    existing.designMixes.set("BC-A", {
      code: "BC-A",
      name: "Base course A",
      outputMaterial: "BASECOURSE",
      components: [
        { materialCode: "G1", percent: 50 },
        { materialCode: "WASTE", percent: 50 },
      ],
      active: true,
    });
    const row = (material: string, percent: number) => ({
      "Mix Code": "BC-A",
      "Mix Name": "Base course A (renamed)",
      "Output Material": "BASECOURSE",
      "Component Material": material,
      "Percent (by volume)": percent,
    });
    const renamed = planImport({ designMixes: [row("G1", 50), row("WASTE", 50)] }, existing, OPTIONS);
    expect(renamed.errors).toEqual([]);
    expect(renamed.designMixes[0].record.name).toBe("Base course A (renamed)");

    const changed = planImport({ designMixes: [row("G1", 60), row("WASTE", 40)] }, existing, OPTIONS);
    expect(changed.errors[0].message).toContain("Recipes can't change");
  });

  it("applies customer prices, replacing a listed customer's prices only", () => {
    const existing = emptyExisting();
    const g1 = planImport({ materials: materialRows }, existing, OPTIONS).materials;
    for (const { record } of g1) existing.materials.set(record.code, record as Material);
    existing.customers.set("ACME", {
      code: "ACME",
      name: "Acme Builders",
      contactPerson: "",
      phone: "",
      address: "",
      tin: "",
      creditTermsDays: 30,
      prices: { G1: 1100, BASECOURSE: 850 },
      active: true,
    });
    const plan = planImport(
      {
        customers: [{ Code: "NEWCO", Name: "New Co", "Credit Terms (days)": 15 }],
        customerPrices: [
          { "Customer Code": "acme", "Material Code": "G1", "Price (PHP/cu.m)": 1150 },
          { "Customer Code": "NEWCO", "Material Code": "BASECOURSE", "Price (PHP/cu.m)": 880 },
          { "Customer Code": "NEWCO", "Material Code": "BOULDERS", "Price (PHP/cu.m)": 10 },
          { "Customer Code": "GHOST", "Material Code": "G1", "Price (PHP/cu.m)": 1 },
        ],
      },
      existing,
      OPTIONS,
    );
    const byCode = Object.fromEntries(plan.customers.map((c) => [c.record.code, c.record]));
    expect(byCode.ACME.prices).toEqual({ G1: 1150 });
    expect(byCode.NEWCO.prices).toEqual({ BASECOURSE: 880 });
    expect(plan.errors.map((e) => e.message)).toEqual([
      "BOULDERS is a raw material and isn't sold.",
      "Customer GHOST doesn't exist.",
    ]);
  });
});

describe("planImport — opening balances", () => {
  const opening = (code: string, qty: number | string, date: unknown = "2026-12-31") => ({
    "Material Code": code,
    "Quantity (cu.m)": qty,
    "As-of Date": date as string,
  });

  it("creates one opening balance per material, accepting Excel dates", () => {
    const plan = planImport(
      {
        materials: materialRows,
        openingBalances: [opening("G1", 1250.5, new Date(Date.UTC(2026, 11, 31))), opening("WASTE", 0)],
      },
      emptyExisting(),
      OPTIONS,
    );
    expect(plan.errors).toEqual([]);
    expect(plan.openingBalances).toEqual([
      { materialCode: "G1", quantity: 1250.5, asOfDate: "2026-12-31" },
      { materialCode: "WASTE", quantity: 0, asOfDate: "2026-12-31" },
    ]);
  });

  it("rejects unknown materials, duplicates, changes to an existing balance, and non-admins", () => {
    const existing = emptyExisting();
    const created = planImport({ materials: materialRows }, existing, OPTIONS).materials;
    for (const { record } of created) existing.materials.set(record.code, record);
    existing.openingBalances.set("G1", { materialCode: "G1", quantity: 100, asOfDate: "2026-12-31" });

    const plan = planImport(
      {
        openingBalances: [
          opening("G1", 100),
          opening("WASTE", 5),
          opening("WASTE", 6),
          opening("NOPE", 1),
          opening("BOULDERS", 200),
        ],
      },
      existing,
      OPTIONS,
    );
    expect(plan.unchanged).toBe(1);
    expect(plan.openingBalances.map((o) => o.materialCode)).toEqual(["WASTE", "BOULDERS"]);
    expect(plan.errors.map((e) => e.message)).toEqual(["WASTE is already on row 3.", "Material NOPE doesn't exist."]);

    const changed = planImport({ openingBalances: [opening("G1", 120)] }, existing, OPTIONS);
    expect(changed.errors[0].message).toContain("already has an opening balance");

    const staff = planImport({ openingBalances: [opening("WASTE", 5)] }, existing, {
      ...OPTIONS,
      canSetOpeningBalances: false,
    });
    expect(staff.errors[0].message).toBe("Only an Admin can import opening balances.");
    expect(planSize(staff)).toBe(0);
  });
});
