/**
 * Builds public/templates/CP-Inventory-starter.xlsx: the import workbook with the plant's
 * materials pre-listed and the numbers left blank to fill in before go-live.
 *
 *   npx esbuild scripts/make-starter-workbook.ts --bundle --platform=node --outfile=/tmp/starter.cjs && node /tmp/starter.cjs
 */
import { writeFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { buildMasterWorkbook } from "../src/lib/master/excel";
import type { Material } from "../src/lib/master/schemas";

const MATERIALS: [string, string, Material["type"], Material["murReport"]][] = [
  ["BOULDERS", "Boulders", "raw", "boulders"],
  ["RCA", "RCA (recycled concrete aggregates)", "raw", "rca"],
  ["G1", "G1", "product", "aggregates"],
  ["AGG-34", '3/4" Aggregate', "product", "aggregates"],
  ["AGG-38", '3/8" Aggregate', "product", "aggregates"],
  ["S1", "S1 Sand", "product", "aggregates"],
  ["WASTE", "Waste / Fines", "byproduct", "aggregates"],
  ["BASECOURSE", "Base Course", "blended", "aggregates"],
];

(async () => {
  const buffer = await buildMasterWorkbook(
    {
      materials: MATERIALS.map(([code, name, type, murReport]) => ({
        code,
        name,
        type,
        murReport,
        bucketCapacity: 0,
        unitWeight: 0,
        sellingPrice: 0,
        reorderPoint: 0,
        criticalLevel: 0,
        active: true,
      })),
      materialCosts: new Map(),
      designMixes: [],
      suppliers: [],
      haulers: [],
      operators: [],
      trucks: [],
      customers: [],
      openingBalances: [],
    },
    { includeCosts: true },
  );
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const yellow = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FFFFF3B0" } };

  // Materials: blank the numbers (bucket, unit weight, cost, price, reorder) and highlight them.
  const materials = workbook.getWorksheet("Materials")!;
  for (let row = 2; row <= MATERIALS.length + 1; row += 1) {
    for (let col = 5; col <= 9; col += 1) {
      const cell = materials.getCell(row, col);
      cell.value = null;
      cell.fill = yellow;
    }
  }
  // Opening balances: one row per material, quantity and date to fill in.
  const opening = workbook.getWorksheet("Opening Balances")!;
  MATERIALS.forEach(([code], i) => {
    opening.getCell(i + 2, 1).value = code;
    opening.getCell(i + 2, 2).fill = yellow;
    opening.getCell(i + 2, 3).fill = yellow;
  });
  const instructions = workbook.getWorksheet("Instructions")!;
  instructions.spliceRows(2, 0, [
    "START HERE",
    "",
    "Fill in the yellow cells: each material's bucket capacity, unit weight, standard cost, selling price and reorder point, and the opening balance quantity with its as-of date (the stockpile survey date). Then add your design mixes, suppliers, haulers, trucks, operators and customers on their sheets, and import the file in Master data > Excel import & export.",
  ]);
  instructions.getRow(2).font = { bold: true };
  writeFileSync("public/templates/CP-Inventory-starter.xlsx", Buffer.from(await workbook.xlsx.writeBuffer()));
  console.log("Wrote public/templates/CP-Inventory-starter.xlsx");
})();
