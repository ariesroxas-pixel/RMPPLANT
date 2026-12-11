import type { Workbook, Worksheet } from "exceljs";
import { normalizeHeader, SHEETS, type Cell, type SheetKey, type SheetRows } from "./importPlan";
import type { Customer, DesignMix, Hauler, Material, OpeningBalance, Supplier, Truck, Operator } from "./schemas";

/** ExcelJS is large, so it is loaded only when an import or export actually happens. */
async function loadExcelJS() {
  const mod = await import("exceljs");
  return (mod as unknown as { default?: typeof import("exceljs") }).default ?? mod;
}

function cellValue(value: unknown): Cell {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "object") {
    const v = value as Record<string, unknown>;
    if ("result" in v) return cellValue(v.result); // formula
    if ("richText" in v && Array.isArray(v.richText)) {
      return (v.richText as { text: string }[]).map((part) => part.text).join("");
    }
    if ("text" in v) return cellValue(v.text); // hyperlink
    if ("error" in v) return null;
  }
  return String(value);
}

function readSheet(sheet: Worksheet): SheetRows {
  const headers: string[] = [];
  sheet.getRow(1).eachCell({ includeEmpty: true }, (cell, col) => {
    headers[col] = String(cellValue(cell.value) ?? "").trim();
  });
  const rows: SheetRows = [];
  for (let r = 2; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const record: Record<string, Cell> = {};
    let hasValue = false;
    headers.forEach((header, col) => {
      if (!header) return;
      const value = cellValue(row.getCell(col).value);
      if (value !== null && !(typeof value === "string" && value.trim() === "")) hasValue = true;
      record[header] = value;
    });
    // Keep blank rows as {} so later rows keep their spreadsheet row numbers in error messages.
    rows.push(hasValue ? record : {});
  }
  while (rows.length > 0 && Object.keys(rows[rows.length - 1]).length === 0) rows.pop();
  return rows;
}

export interface ReadResult {
  sheets: Partial<Record<SheetKey, SheetRows>>;
  ignoredSheets: string[];
}

const SHEET_BY_NAME = new Map<string, SheetKey>(
  (Object.keys(SHEETS) as SheetKey[]).map((key) => [normalizeHeader(SHEETS[key].name), key]),
);

export async function readImportWorkbook(data: ArrayBuffer): Promise<ReadResult> {
  const ExcelJS = await loadExcelJS();
  const workbook: Workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(data);
  const sheets: Partial<Record<SheetKey, SheetRows>> = {};
  const ignoredSheets: string[] = [];
  workbook.eachSheet((sheet) => {
    const key = SHEET_BY_NAME.get(normalizeHeader(sheet.name));
    if (!key) {
      if (normalizeHeader(sheet.name) !== "instructions") ignoredSheets.push(sheet.name);
      return;
    }
    sheets[key] = readSheet(sheet);
  });
  return { sheets, ignoredSheets };
}

export interface ExportData {
  materials: Material[];
  materialCosts: Map<string, number>;
  designMixes: DesignMix[];
  suppliers: Supplier[];
  haulers: Hauler[];
  operators: Operator[];
  trucks: Truck[];
  customers: Customer[];
  openingBalances: OpeningBalance[];
}

const yesNo = (value: boolean) => (value ? "Yes" : "No");

function rowsFor(key: SheetKey, data: ExportData): (string | number)[][] {
  switch (key) {
    case "materials":
      return data.materials.map((m) => [
        m.code,
        m.name,
        m.type,
        m.murReport,
        m.bucketCapacity ?? "",
        m.unitWeight ?? "",
        data.materialCosts.get(m.code) ?? "",
        m.sellingPrice,
        m.reorderPoint,
        m.criticalLevel ?? 0,
        yesNo(m.active),
      ]);
    case "designMixes":
      return data.designMixes.flatMap((mix) =>
        mix.components.map((c) => [
          mix.code,
          mix.name,
          mix.outputMaterial,
          c.materialCode,
          c.percent,
          yesNo(mix.active),
        ]),
      );
    case "suppliers":
    case "haulers":
      return (data[key] as (Supplier | Hauler)[]).map((p) => [
        p.code,
        p.name,
        p.contactPerson,
        p.phone,
        p.address,
        yesNo(p.active),
      ]);
    case "operators":
      return data.operators.map((o) => [o.code, o.name, yesNo(o.active)]);
    case "trucks":
      return data.trucks.map((t) => [t.plateNumber, t.haulerCode, t.bodyVolume, yesNo(t.active)]);
    case "customers":
      return data.customers.map((c) => [
        c.code,
        c.name,
        c.contactPerson,
        c.phone,
        c.address,
        c.tin,
        c.creditTermsDays,
        yesNo(c.active),
      ]);
    case "customerPrices":
      return data.customers.flatMap((c) =>
        Object.entries(c.prices)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([material, price]) => [c.code, material, price]),
      );
    case "openingBalances":
      return data.openingBalances.map((o) => [o.materialCode, o.quantity, o.asOfDate]);
  }
}

/**
 * Builds the import template filled with the current data: download, edit, import back.
 * The Standard Cost column is included only for roles that can see costs.
 */
export async function buildMasterWorkbook(data: ExportData, options: { includeCosts: boolean }): Promise<ArrayBuffer> {
  const ExcelJS = await loadExcelJS();
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "IM Bigben";
  workbook.created = new Date();

  const instructions = workbook.addWorksheet("Instructions");
  instructions.columns = [
    { header: "Sheet", key: "sheet", width: 22 },
    { header: "Column", key: "column", width: 28 },
    { header: "How to fill it in", key: "note", width: 80 },
  ];
  instructions.getRow(1).font = { bold: true };
  instructions.addRow({
    sheet: "All sheets",
    column: "",
    note: "Row 1 holds the column headers; keep them. Existing codes are updated, new codes are added. Nothing is deleted: set Active to No instead.",
  });

  for (const key of Object.keys(SHEETS) as SheetKey[]) {
    const def = SHEETS[key];
    const columns = def.columns.filter((c) => options.includeCosts || !("costOnly" in c && c.costOnly));
    const sheet = workbook.addWorksheet(def.name, { views: [{ state: "frozen", ySplit: 1 }] });
    sheet.columns = columns.map((c) => ({ header: c.header, key: c.key, width: Math.max(14, c.header.length + 4) }));
    const header = sheet.getRow(1);
    header.font = { bold: true, color: { argb: "FFFFFFFF" } };
    header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F3B35" } };

    const keep = def.columns.map((c) => columns.includes(c));
    for (const values of rowsFor(key, data)) sheet.addRow(values.filter((_, i) => keep[i]));

    for (const column of columns) {
      instructions.addRow({
        sheet: def.name,
        column: column.header,
        note: "note" in column ? (column.note ?? "") : "",
      });
    }
  }

  return (await workbook.xlsx.writeBuffer()) as ArrayBuffer;
}

export function downloadFile(data: ArrayBuffer, fileName: string): void {
  const blob = new Blob([data], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
