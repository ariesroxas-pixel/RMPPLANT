import { describe, expect, it } from "vitest";
import type { MurBlock } from "./mur";
import { stockCard } from "./stockCard";

const ev = (over: Partial<MurBlock["events"][number]>): MurBlock["events"][number] => ({
  date: "2026-12-01",
  direction: "in",
  quantity: 0,
  party: "",
  qdrNumber: "",
  customerPo: "",
  plateNumber: "",
  buckets: null,
  remarks: "",
  totalStock: 0,
  ending: 0,
  ...over,
});

describe("stockCard", () => {
  it("puts ins and outs in their columns with cost and the supplier / RS remarks", () => {
    const block: MurBlock = {
      materialCode: "G1",
      materialName: "Gravel G-1",
      unit: "cu.m",
      beginning: 10,
      totalIn: 20,
      totalOut: 5,
      ending: 25,
      events: [
        ev({ source: "delivery", quantity: 20, party: "ABC Quarry", qdrNumber: "777", poNumber: "PO-1", ending: 30 }),
        ev({
          source: "issuance",
          direction: "out",
          date: "2026-12-02",
          quantity: 5,
          party: "Batching",
          customerPo: "RS# 41",
          qdrNumber: "WS-000001",
          ending: 25,
        }),
      ],
    };
    const { rows, totals } = stockCard([block], (_, e) => (e.source === "delivery" ? 450 : 400));
    expect(rows[0]).toMatchObject({
      beginning: 10,
      inQty: 20,
      inFrom: "ABC Quarry",
      inDate: "2026-12-01",
      outQty: null,
      cost: 450,
      totalCost: 9000,
      ending: 30,
      remarks: "ABC Quarry · DR# 777 · PO# PO-1",
    });
    expect(rows[1]).toMatchObject({ beginning: null, outQty: 5, outTo: "Batching", totalCost: 2000, ending: 25 });
    expect(rows[1].remarks).toBe("RS# 41 · WS WS-000001");
    expect(totals[0]).toMatchObject({ inCost: 9000, outCost: 2000, ending: 25 });
  });
});
