import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import type { MurData, MurEvent } from "./mur";
import { fillMurTemplate, murFileName } from "./murExcel";

const template = (name: string) => {
  const file = readFileSync(`public/templates/${name}`);
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
};

function event(day: number, direction: "in" | "out", quantity: number, ending: number): MurEvent {
  return {
    date: `2026-12-${String(day).padStart(2, "0")}`,
    direction,
    quantity,
    party: direction === "in" ? "Rock Supply" : "Juan",
    qdrNumber: direction === "in" ? `Q${day}` : "",
    customerPo: "",
    plateNumber: direction === "in" ? "ABC 1" : "",
    buckets: direction === "out" ? 10 : null,
    remarks: "",
    totalStock: direction === "in" ? ending : ending + quantity,
    ending,
  };
}

async function read(buffer: ArrayBuffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  return workbook.worksheets[0];
}

const value = (ws: ExcelJS.Worksheet, address: string) => {
  const v = ws.getCell(address).value as unknown;
  return v && typeof v === "object" && "result" in (v as object) ? (v as { result: unknown }).result : v;
};

describe("Boulders MUR (F-IM-1.2c)", () => {
  const data: MurData = {
    kind: "boulders",
    month: "2026-12",
    blocks: [
      {
        materialCode: "BOULDERS",
        materialName: "Boulders",
        unit: "cu.m",
        beginning: 100,
        events: [event(1, "out", 72, 28), event(2, "in", 18, 46)],
        totalIn: 18,
        totalOut: 72,
        ending: 46,
      },
    ],
  };

  it("fills the header, rows, running balance and totals", async () => {
    const ws = await read(await fillMurTemplate(template("F-IM-1.2c.xlsx"), data, { siteLocation: "Main plant" }));
    expect(ws.getCell("B6").value).toBe("December 1–31, 2026");
    expect(ws.getCell("B7").value).toBe("Main plant");
    expect(ws.getCell("A12").value).toBe("Boulders");
    expect(ws.getCell("C12").value).toBe(100);
    expect(ws.getCell("L12").value).toBe("Juan");
    expect(value(ws, "N12")).toBe(72);
    expect(value(ws, "O12")).toBe(28);
    expect(ws.getCell("G13").value).toBe("Q2");
    expect((ws.getCell("J13").value as { formula: string }).formula).toBe("O12+I13");
    expect(value(ws, "O13")).toBe(46);
    expect((ws.getCell("I38").value as { formula: string }).formula).toBe("SUM(I12:I36)");
    expect(value(ws, "O38")).toBe(46);
    expect(ws.getImages()).toHaveLength(1);
  });

  it("inserts rows for a busy month and moves the totals down", async () => {
    const events = Array.from({ length: 40 }, (_, i) => event((i % 28) + 1, "in", 1, 101 + i));
    const busy: MurData = { ...data, blocks: [{ ...data.blocks[0], events, totalIn: 40, totalOut: 0, ending: 140 }] };
    const ws = await read(await fillMurTemplate(template("F-IM-1.2c.xlsx"), busy, { siteLocation: "" }));
    // 40 rows needed, 25 available: 15 inserted, totals move from row 38 to 53.
    expect(value(ws, "O51")).toBe(140);
    expect((ws.getCell("I53").value as { formula: string }).formula).toBe("SUM(I12:I51)");
    expect(value(ws, "O53")).toBe(140);
    expect(ws.getCell("P53").value).toBe("END BALANCE");
  });

  it("labels the RCA report", async () => {
    const rca: MurData = { ...data, kind: "rca", blocks: [{ ...data.blocks[0], materialName: "RCA" }] };
    const ws = await read(await fillMurTemplate(template("F-IM-1.2c.xlsx"), rca, { siteLocation: "" }));
    expect(String(ws.getCell("A4").value)).toContain("RCA");
    expect(ws.getCell("B38").value).toBe("RCA TOTAL");
    expect(murFileName(rca)).toBe("F-IM-1.2c_MUR_RCA_2026-12.xlsx");
  });
});

describe("Aggregates MUR (F-IM-1.2d)", () => {
  it("writes one block per material with hauling on the right", async () => {
    const data: MurData = {
      kind: "aggregates",
      month: "2026-12",
      blocks: [
        {
          materialCode: "G1",
          materialName: "G1",
          unit: "cu.m",
          beginning: 10,
          events: [
            { ...event(1, "in", 30, 40), party: "Juan", buckets: 20, qdrNumber: "" },
            {
              ...event(4, "out", 12, 28),
              party: "JMT Trucking",
              qdrNumber: "2001",
              customerPo: "PO-9",
              plateNumber: "XYZ 9",
            },
          ],
          totalIn: 30,
          totalOut: 12,
          ending: 28,
        },
        {
          materialCode: "S1",
          materialName: "S1 Sand",
          unit: "cu.m",
          beginning: 5,
          events: [],
          totalIn: 0,
          totalOut: 0,
          ending: 5,
        },
      ],
    };
    const ws = await read(await fillMurTemplate(template("F-IM-1.2d.xlsx"), data, { siteLocation: "" }));
    expect(ws.getCell("E11").value).toBe("Juan");
    expect(ws.getCell("F11").value).toBe(20);
    expect(ws.getCell("I12").value).toBe("JMT Trucking");
    expect(ws.getCell("J12").value).toBe("2001");
    expect(ws.getCell("K12").value).toBe("PO-9");
    expect((ws.getCell("N12").value as { formula: string }).formula).toBe("N11+G12-M12");
    expect(value(ws, "N12")).toBe(28);
    expect(ws.getCell("A13").value).toBe("S1 Sand");
    expect(value(ws, "N13")).toBe(5);
    expect(value(ws, "G43")).toBe(30);
    expect(value(ws, "M43")).toBe(12);
  });
});
