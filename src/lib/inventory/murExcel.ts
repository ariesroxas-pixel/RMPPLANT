import type { CellValue, Workbook, Worksheet } from "exceljs";
import { periodCoveredLabel } from "./balances";
import type { MurData, MurEvent, MurKind } from "./mur";

/**
 * Fills the plant's own MUR templates (public/templates/F-IM-1.2c.xlsx and F-IM-1.2d.xlsx),
 * keeping their logo, borders, column widths and print setup. Running-balance cells are
 * written as formulas (with their values) so the sheet stays correct if someone edits it.
 */

export const MUR_TEMPLATE: Record<MurKind, string> = {
  boulders: "/templates/F-IM-1.2c.xlsx",
  rca: "/templates/F-IM-1.2c.xlsx",
  aggregates: "/templates/F-IM-1.2d.xlsx",
};

interface Layout {
  firstRow: number;
  lastRow: number;
  totalRow: number;
  /** Merged ranges on the totals row (columns only); they move if rows are inserted. */
  totalMerges: [string, string][];
  in: { date: string; party: string; qdr?: string; plate?: string; buckets?: string; qty: string };
  out: { date: string; party: string; qdr?: string; po?: string; plate?: string; buckets?: string; qty: string };
  /** Running "total stock" column (Boulders template only). */
  totalStock?: string;
  ending: string;
  remarks: string;
}

const RAW_LAYOUT: Layout = {
  firstRow: 12,
  lastRow: 36,
  totalRow: 38,
  totalMerges: [
    ["D", "H"],
    ["J", "M"],
  ],
  in: { date: "D", party: "E", qdr: "G", plate: "H", qty: "I" },
  out: { date: "K", party: "L", buckets: "M", qty: "N" },
  totalStock: "J",
  ending: "O",
  remarks: "P",
};

const AGGREGATES_LAYOUT: Layout = {
  firstRow: 11,
  lastRow: 42,
  totalRow: 43,
  totalMerges: [],
  in: { date: "D", party: "E", buckets: "F", qty: "G" },
  out: { date: "H", party: "I", qdr: "J", po: "K", plate: "L", qty: "M" },
  ending: "N",
  remarks: "O",
};

const QTY_FORMAT = "#,##0.00";
const DATE_FORMAT = "mm/dd/yyyy";

function toExcelDate(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

async function loadExcelJS() {
  const mod = await import("exceljs");
  return (mod as unknown as { default?: typeof import("exceljs") }).default ?? mod;
}

function set(ws: Worksheet, address: string, value: CellValue, numFmt?: string) {
  const cell = ws.getCell(address);
  cell.value = value;
  if (numFmt) cell.numFmt = numFmt;
}

/** Long names and remarks shrink to fit their cell instead of spilling over or being cut off. */
function setText(ws: Worksheet, address: string, value: string, horizontal?: "left") {
  const cell = ws.getCell(address);
  cell.value = value;
  cell.alignment = { ...cell.alignment, shrinkToFit: true, wrapText: false, ...(horizontal ? { horizontal } : {}) };
}

function formula(expression: string, result: number): CellValue {
  return { formula: expression, result } as CellValue;
}

function writeEvent(ws: Worksheet, layout: Layout, row: number, event: MurEvent) {
  const side = event.direction === "in" ? layout.in : layout.out;
  set(ws, `${side.date}${row}`, toExcelDate(event.date), DATE_FORMAT);
  if (event.party) setText(ws, `${side.party}${row}`, event.party);
  if (side.qdr && event.qdrNumber) setText(ws, `${side.qdr}${row}`, event.qdrNumber);
  if ("po" in side && side.po && event.customerPo) setText(ws, `${side.po}${row}`, event.customerPo);
  if (side.plate && event.plateNumber) setText(ws, `${side.plate}${row}`, event.plateNumber);
  if (side.buckets && event.buckets !== null) set(ws, `${side.buckets}${row}`, event.buckets);
  set(ws, `${side.qty}${row}`, event.quantity, QTY_FORMAT);
  if (event.remarks) setText(ws, `${layout.remarks}${row}`, event.remarks, "left");
}

export interface MurExportOptions {
  siteLocation: string;
}

export async function fillMurTemplate(
  template: ArrayBuffer,
  data: MurData,
  options: MurExportOptions,
): Promise<ArrayBuffer> {
  const ExcelJS = await loadExcelJS();
  const workbook: Workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(template);
  workbook.calcProperties.fullCalcOnLoad = true;
  const ws = workbook.worksheets[0];
  const layout = data.kind === "aggregates" ? AGGREGATES_LAYOUT : RAW_LAYOUT;

  ws.getCell("B6").value = periodCoveredLabel(data.month);
  ws.getCell("B7").value = options.siteLocation;
  if (data.kind === "rca") {
    // The template's title is part of the logo image; label the material clearly.
    const label = ws.getCell("A4");
    label.value = "Material: RCA (recycled concrete aggregates)";
    label.font = { bold: true, size: 11 };
    label.alignment = { horizontal: "left", vertical: "middle", wrapText: false };
  }

  // Make room when the month has more movements than the template's printed rows.
  const rowsNeeded = data.blocks.reduce((sum, block) => sum + Math.max(1, block.events.length), 0);
  const capacity = layout.lastRow - layout.firstRow + 1;
  const extra = Math.max(0, rowsNeeded - capacity);
  if (extra > 0) {
    for (const [from, to] of layout.totalMerges) ws.unMergeCells(`${from}${layout.totalRow}:${to}${layout.totalRow}`);
    ws.duplicateRow(layout.lastRow, extra, true);
    for (const [from, to] of layout.totalMerges) {
      ws.mergeCells(`${from}${layout.totalRow + extra}:${to}${layout.totalRow + extra}`);
    }
  }
  const lastRow = layout.lastRow + extra;
  const totalRow = layout.totalRow + extra;

  let row = layout.firstRow;
  const blockEndRows: number[] = [];
  for (const block of data.blocks) {
    const firstOfBlock = row;
    setText(ws, `A${row}`, block.materialName);
    set(ws, `B${row}`, block.unit);
    set(ws, `C${row}`, block.beginning, QTY_FORMAT);
    const events = block.events.length > 0 ? block.events : [null];
    events.forEach((event, index) => {
      const r = firstOfBlock + index;
      if (event) writeEvent(ws, layout, r, event);
      const previous = index === 0 ? `C${r}` : `${layout.ending}${r - 1}`;
      const ending = event?.ending ?? block.beginning;
      if (layout.totalStock) {
        set(
          ws,
          `${layout.totalStock}${r}`,
          formula(`${previous}+${layout.in.qty}${r}`, event?.totalStock ?? block.beginning),
          QTY_FORMAT,
        );
        set(ws, `${layout.ending}${r}`, formula(`${layout.totalStock}${r}-${layout.out.qty}${r}`, ending), QTY_FORMAT);
      } else {
        set(
          ws,
          `${layout.ending}${r}`,
          formula(`${previous}+${layout.in.qty}${r}-${layout.out.qty}${r}`, ending),
          QTY_FORMAT,
        );
      }
    });
    row = firstOfBlock + events.length;
    blockEndRows.push(row - 1);
  }

  // Totals row (rewritten so the ranges cover any inserted rows).
  const totalIn = data.blocks.reduce((sum, b) => sum + b.totalIn, 0);
  const totalOut = data.blocks.reduce((sum, b) => sum + b.totalOut, 0);
  set(
    ws,
    `${layout.in.qty}${totalRow}`,
    formula(`SUM(${layout.in.qty}${layout.firstRow}:${layout.in.qty}${lastRow})`, totalIn),
  );
  set(
    ws,
    `${layout.out.qty}${totalRow}`,
    formula(`SUM(${layout.out.qty}${layout.firstRow}:${layout.out.qty}${lastRow})`, totalOut),
  );
  if (data.kind !== "aggregates") {
    const endings = data.blocks.reduce((sum, b) => sum + b.ending, 0);
    set(ws, `O${totalRow}`, formula(blockEndRows.map((r) => `O${r}`).join("+") || "0", endings));
    set(ws, `B${totalRow}`, data.kind === "rca" ? "RCA TOTAL" : "BOULDERS TOTAL");
  }

  // Print the report's columns only, one page wide (as many pages tall as needed).
  ws.pageSetup.printArea = `A1:${layout.remarks}${totalRow}`;
  ws.pageSetup.fitToPage = true;
  ws.pageSetup.fitToWidth = 1;
  ws.pageSetup.fitToHeight = 0;
  ws.pageSetup.printTitlesRow = "9:10";

  return (await workbook.xlsx.writeBuffer()) as ArrayBuffer;
}

export function murFileName(data: MurData): string {
  const code =
    data.kind === "aggregates"
      ? "F-IM-1.2d_MUR_Aggregates"
      : `F-IM-1.2c_MUR_${data.kind === "rca" ? "RCA" : "Boulders"}`;
  return `${code}_${data.month}.xlsx`;
}
