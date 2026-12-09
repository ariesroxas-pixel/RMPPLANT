import { ENTRY_TYPE_LABELS, type LedgerEntry } from "../ledger/entries";
import type { Material, MurReport } from "../master/schemas";
import { formatQty } from "../master/form";
import { roundQty } from "../units";
import { chronological, monthEnd, monthStart, type Balances, type DatedEntry, type Month } from "./balances";

/**
 * Material Utilization Report data (F-IM-1.2c Boulders/RCA, F-IM-1.2d Aggregates).
 * One row per stock movement in date order, with a running balance, so the report's
 * Ending Balance column always reconciles.
 */

export type MurKind = Exclude<MurReport, "none">;

export const MUR_TITLES: Record<MurKind, string> = {
  boulders: "MUR — Boulders (F-IM-1.2c)",
  rca: "MUR — RCA (F-IM-1.2c)",
  aggregates: "MUR — Aggregates (F-IM-1.2d)",
};

export interface MurEvent {
  date: string;
  direction: "in" | "out";
  quantity: number;
  /** Supplier (deliveries), operator (feed/production) or hauler (hauling). */
  party: string;
  qdrNumber: string;
  customerPo: string;
  plateNumber: string;
  buckets: number | null;
  remarks: string;
  /** Beginning/previous ending + quantity in. */
  totalStock: number;
  /** Running balance after this movement. */
  ending: number;
}

export interface MurBlock {
  materialCode: string;
  materialName: string;
  unit: string;
  beginning: number;
  events: MurEvent[];
  totalIn: number;
  totalOut: number;
  ending: number;
}

export interface MurData {
  kind: MurKind;
  month: Month;
  blocks: MurBlock[];
}

export interface MurNames {
  suppliers: Map<string, string>;
  operators: Map<string, string>;
  haulers: Map<string, string>;
  mixes: Map<string, string>;
  /** Plants and project sites that withdraw aggregates. */
  requestingUnits?: Map<string, string>;
}

const REASONS: Record<string, string> = {
  survey: "stockpile survey",
  spillage: "spillage",
  damage: "damaged / contaminated",
  measurement: "measurement correction",
  "waste-trueup": "waste estimate true-up",
  "entry-error": "wrong entry",
  other: "other",
};

export function reasonLabel(reason: string): string {
  return REASONS[reason] ?? reason;
}

type Movement = Omit<MurEvent, "totalStock" | "ending">;

function blank(date: string, direction: "in" | "out", quantity: number): Movement {
  return {
    date,
    direction,
    quantity,
    party: "",
    qdrNumber: "",
    customerPo: "",
    plateNumber: "",
    buckets: null,
    remarks: "",
  };
}

/** The movements an entry makes for one material (an entry can touch several, e.g. blending). */
function movementsFor(entry: LedgerEntry, materialCode: string, names: MurNames): Movement[] {
  const name = (map: Map<string, string>, code: string) => (code ? (map.get(code) ?? code) : "");
  switch (entry.type) {
    case "delivery":
      if (entry.materialCode !== materialCode) return [];
      return [
        {
          ...blank(entry.date, "in", entry.quantity),
          party: name(names.suppliers, entry.supplierCode),
          qdrNumber: entry.qdrNumber,
          plateNumber: entry.plateNumber,
          remarks: entry.remarks,
        },
      ];
    case "feed":
    case "production":
      if (entry.materialCode !== materialCode) return [];
      return [
        {
          ...blank(entry.date, entry.type === "feed" ? "out" : "in", entry.quantity),
          party: name(names.operators, entry.operatorCode),
          buckets: entry.buckets,
          remarks: [
            entry.method === "tonnes" ? `Mobile Automation ${formatQty(entry.tons)} t` : "",
            entry.equipment && `Loader ${entry.equipment}`,
            entry.remarks,
          ]
            .filter(Boolean)
            .join("; "),
        },
      ];
    case "waste":
      if (entry.materialCode !== materialCode) return [];
      return [
        {
          ...blank(entry.date, "in", entry.quantity),
          party: name(names.operators, entry.operatorCode),
          remarks: ["Estimate", entry.remarks].filter(Boolean).join("; "),
        },
      ];
    case "blending": {
      const mix = name(names.mixes, entry.mixCode);
      const result: Movement[] = [];
      for (const component of entry.components) {
        if (component.materialCode === materialCode) {
          result.push({
            ...blank(entry.date, "out", component.quantity),
            remarks: `Used in blending (${mix}, ${component.percent}%)`,
          });
        }
      }
      if (entry.outputMaterial === materialCode) {
        result.push({
          ...blank(entry.date, "in", entry.quantity),
          party: name(names.operators, entry.operatorCode),
          buckets: entry.buckets,
          remarks: [`Blended (${mix})`, entry.remarks].filter(Boolean).join("; "),
        });
      }
      return result;
    }
    case "hauling":
      if (entry.materialCode !== materialCode) return [];
      return [
        {
          ...blank(entry.date, "out", entry.quantity),
          party: name(names.haulers, entry.haulerCode),
          qdrNumber: entry.qdrNumber,
          customerPo: entry.customerPo,
          plateNumber: entry.plateNumber,
          remarks: [
            entry.basis === "weighbridge" ? `Weighbridge ${formatQty(entry.weighbridgeTons)} t` : "",
            entry.remarks,
          ]
            .filter(Boolean)
            .join("; "),
        },
      ];
    case "issuance":
      if (entry.materialCode !== materialCode) return [];
      return [
        {
          ...blank(entry.date, "out", entry.quantity),
          party: name(names.requestingUnits ?? new Map(), entry.unitCode),
          qdrNumber: entry.slipNumber,
          customerPo: `${entry.docType}# ${entry.docNumber}`,
          plateNumber: entry.plateNumber,
          remarks: [
            entry.unit === "ton" ? `${formatQty(entry.issuedQty)} t` : "",
            entry.receivedBy && `Received by ${entry.receivedBy}`,
            entry.remarks,
          ]
            .filter(Boolean)
            .join("; "),
        },
      ];
    case "adjustment":
      if (entry.materialCode !== materialCode) return [];
      return [
        {
          ...blank(entry.date, entry.quantity >= 0 ? "in" : "out", Math.abs(entry.quantity)),
          remarks: `Adjustment: ${reasonLabel(entry.reason)}${entry.note ? ` (${entry.note})` : ""}`,
        },
      ];
    case "reversal":
      return entry.lines
        .filter((line) => line.materialCode === materialCode)
        .map((line) => ({
          ...blank(entry.date, line.quantity >= 0 ? "in" : "out", Math.abs(line.quantity)),
          remarks: `Reversal of ${ENTRY_TYPE_LABELS[entry.reversedType].toLowerCase()}${entry.note ? `: ${entry.note}` : ""}`,
        }));
    case "opening":
      return []; // counted in the beginning balance
  }
}

/**
 * Builds the report for one month. `before` = balances at the end of the previous month.
 * Opening balances dated inside the month are added to the beginning balance.
 */
export function buildMur(
  kind: MurKind,
  month: Month,
  materials: Material[],
  before: Balances,
  monthEntries: (DatedEntry & { recordedAt?: number })[],
  names: MurNames,
): MurData {
  const start = monthStart(month);
  const end = monthEnd(month);
  const inMonth = chronological(monthEntries.filter(({ entry }) => entry.date >= start && entry.date <= end));
  const reported = materials.filter((m) => m.murReport === kind).sort((a, b) => a.code.localeCompare(b.code));

  const blocks = reported.map((material): MurBlock => {
    const openings = inMonth
      .filter(({ entry }) => entry.type === "opening" && entry.materialCode === material.code)
      .reduce((sum, { entry }) => sum + (entry as { quantity: number }).quantity, 0);
    const beginning = roundQty((before[material.code] ?? 0) + openings);
    let balance = beginning;
    let totalIn = 0;
    let totalOut = 0;
    const events = inMonth.flatMap(({ entry }) =>
      movementsFor(entry, material.code, names).map((movement) => {
        const totalStock = roundQty(balance + (movement.direction === "in" ? movement.quantity : 0));
        balance = roundQty(totalStock - (movement.direction === "out" ? movement.quantity : 0));
        if (movement.direction === "in") totalIn = roundQty(totalIn + movement.quantity);
        else totalOut = roundQty(totalOut + movement.quantity);
        return { ...movement, totalStock, ending: balance };
      }),
    );
    return {
      materialCode: material.code,
      materialName: material.name,
      unit: "cu.m",
      beginning,
      events,
      totalIn,
      totalOut,
      ending: balance,
    };
  });

  return { kind, month, blocks };
}
