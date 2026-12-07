/** Simple formatted Excel exports (AR aging, Statement of Account). */

export interface ExportColumn {
  header: string;
  width?: number;
  money?: boolean;
}

export interface ExportSheet {
  name: string;
  title: string;
  subtitle: string[];
  columns: ExportColumn[];
  rows: (string | number)[][];
  /** Optional bold last row, e.g. totals. */
  totalRow?: (string | number)[];
}

const MONEY_FORMAT = "#,##0.00;[Red]-#,##0.00";

export async function buildTableWorkbook(sheet: ExportSheet): Promise<ArrayBuffer> {
  const mod = await import("exceljs");
  const ExcelJS = (mod as unknown as { default?: typeof import("exceljs") }).default ?? mod;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "CP Inventory";
  const ws = workbook.addWorksheet(sheet.name, {
    pageSetup: { orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
  });
  ws.addRow([sheet.title]).font = { bold: true, size: 14 };
  for (const line of sheet.subtitle) ws.addRow([line]);
  ws.addRow([]);
  const header = ws.addRow(sheet.columns.map((c) => c.header));
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
  });
  const headerRow = header.number;
  const style = (values: (string | number)[], bold = false) => {
    const row = ws.addRow(values);
    sheet.columns.forEach((c, i) => {
      if (c.money) row.getCell(i + 1).numFmt = MONEY_FORMAT;
    });
    if (bold) row.font = { bold: true };
  };
  for (const values of sheet.rows) style(values);
  if (sheet.totalRow) style(sheet.totalRow, true);
  sheet.columns.forEach((c, i) => {
    ws.getColumn(i + 1).width = c.width ?? Math.max(12, c.header.length + 2);
  });
  ws.views = [{ state: "frozen", ySplit: headerRow }];
  return (await workbook.xlsx.writeBuffer()) as ArrayBuffer;
}
