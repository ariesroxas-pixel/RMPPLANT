import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { readImportWorkbook } from "./excel";
import { emptyExisting, planImport } from "./importPlan";

const OPTIONS = { canSeeCosts: true, canSetOpeningBalances: true };

function starter(): ArrayBuffer {
  const file = readFileSync("public/templates/CP-Inventory-starter.xlsx");
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
}

describe("go-live starter workbook", () => {
  it("lists the plant's eight materials and refuses to import until the numbers are filled in", async () => {
    const { sheets, ignoredSheets } = await readImportWorkbook(starter());
    expect(ignoredSheets).toEqual([]);
    const plan = planImport(sheets, emptyExisting(), OPTIONS);
    expect(plan.materials).toHaveLength(0);
    const materialErrors = plan.errors.filter((e) => e.sheet === "Materials");
    expect(new Set(materialErrors.map((e) => e.row)).size).toBe(8);
    expect(materialErrors[0].message).toMatch(/must be a number/);
    expect(plan.errors.some((e) => e.sheet === "Opening Balances")).toBe(true);
  });

  it("imports cleanly once the yellow cells are filled", async () => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(starter());
    const materials = workbook.getWorksheet("Materials")!;
    for (let row = 2; row <= 9; row += 1) {
      [1.5, 1.6, 500, 1000, 50].forEach((value, i) => (materials.getCell(row, 5 + i).value = value));
    }
    const opening = workbook.getWorksheet("Opening Balances")!;
    for (let row = 2; row <= 9; row += 1) {
      opening.getCell(row, 2).value = 100;
      opening.getCell(row, 3).value = "2026-12-31";
    }
    const { sheets } = await readImportWorkbook((await workbook.xlsx.writeBuffer()) as ArrayBuffer);
    const plan = planImport(sheets, emptyExisting(), OPTIONS);
    expect(plan.errors).toEqual([]);
    expect(plan.materials.map((m) => m.record.code)).toEqual([
      "BOULDERS",
      "RCA",
      "G1",
      "AGG-34",
      "AGG-38",
      "S1",
      "WASTE",
      "BASECOURSE",
    ]);
    expect(plan.materialCosts).toHaveLength(8);
    expect(plan.openingBalances).toHaveLength(8);
  });
});
