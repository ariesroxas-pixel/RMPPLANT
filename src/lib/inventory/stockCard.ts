import type { MurBlock, MurEvent } from "./mur";
import { roundQty } from "../units";

/**
 * Stock card (movement) rows from the MUR movements: Beginning balance, In (qty, from, date,
 * cost, total cost), Out (qty, to, date, cost, total cost), Ending balance and Remarks
 * (supplier and DR# for deliveries, RS/PO# and WS No. for withdrawals).
 */
export interface StockCardRow {
  materialCode: string;
  materialName: string;
  unit: string;
  /** Beginning balance on the material's first row only. */
  beginning: number | null;
  inQty: number | null;
  inFrom: string;
  inDate: string;
  outQty: number | null;
  outTo: string;
  outDate: string;
  /** Unit cost (₱ per cu.m): the PO price for a delivery, else the standard cost. */
  cost: number | null;
  totalCost: number | null;
  ending: number;
  remarks: string;
}

export interface StockCardTotals {
  materialCode: string;
  beginning: number;
  totalIn: number;
  totalOut: number;
  ending: number;
  inCost: number | null;
  outCost: number | null;
}

/** "From" / "To" and the Remarks of one movement. */
function describe(e: MurEvent): { party: string; remarks: string } {
  switch (e.source) {
    case "delivery":
      return {
        party: e.party,
        remarks: [e.party, e.qdrNumber && `DR# ${e.qdrNumber}`, e.poNumber && `PO# ${e.poNumber}`, e.remarks]
          .filter(Boolean)
          .join(" · "),
      };
    case "issuance":
      return {
        party: e.party,
        remarks: [e.customerPo, e.qdrNumber && `WS ${e.qdrNumber}`, e.remarks].filter(Boolean).join(" · "),
      };
    case "feed":
      return { party: "Crusher", remarks: [e.party && `Operator ${e.party}`, e.remarks].filter(Boolean).join(" · ") };
    case "production":
      return {
        party: "Crusher output",
        remarks: [e.party && `Operator ${e.party}`, e.remarks].filter(Boolean).join(" · "),
      };
    case "adjustment":
      return { party: "Adjustment", remarks: [e.adjustmentNumber, e.remarks].filter(Boolean).join(" · ") };
    case "reversal":
      return {
        party: "Void / edit",
        remarks: [e.poNumber && `PO# ${e.poNumber}`, e.remarks].filter(Boolean).join(" · "),
      };
    default:
      return { party: e.party, remarks: e.remarks };
  }
}

export function stockCard(
  blocks: MurBlock[],
  unitCost: (materialCode: string, event: MurEvent) => number | null,
): { rows: StockCardRow[]; totals: StockCardTotals[] } {
  const rows: StockCardRow[] = [];
  const totals: StockCardTotals[] = [];
  for (const b of blocks) {
    let inCost: number | null = null;
    let outCost: number | null = null;
    const base = { materialCode: b.materialCode, materialName: b.materialName, unit: b.unit };
    if (b.events.length === 0) {
      rows.push({
        ...base,
        beginning: b.beginning,
        inQty: null,
        inFrom: "",
        inDate: "",
        outQty: null,
        outTo: "",
        outDate: "",
        cost: null,
        totalCost: null,
        ending: b.ending,
        remarks: "No movement",
      });
    }
    b.events.forEach((e, i) => {
      const cost = unitCost(b.materialCode, e);
      const totalCost = cost === null ? null : roundQty(cost * e.quantity, 2);
      if (totalCost !== null) {
        if (e.direction === "in") inCost = roundQty((inCost ?? 0) + totalCost, 2);
        else outCost = roundQty((outCost ?? 0) + totalCost, 2);
      }
      const { party, remarks } = describe(e);
      rows.push({
        ...base,
        beginning: i === 0 ? b.beginning : null,
        inQty: e.direction === "in" ? e.quantity : null,
        inFrom: e.direction === "in" ? party : "",
        inDate: e.direction === "in" ? e.date : "",
        outQty: e.direction === "out" ? e.quantity : null,
        outTo: e.direction === "out" ? party : "",
        outDate: e.direction === "out" ? e.date : "",
        cost,
        totalCost,
        ending: e.ending,
        remarks,
      });
    });
    totals.push({
      materialCode: b.materialCode,
      beginning: b.beginning,
      totalIn: b.totalIn,
      totalOut: b.totalOut,
      ending: b.ending,
      inCost,
      outCost,
    });
  }
  return { rows, totals };
}
