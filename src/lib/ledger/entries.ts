import { z } from "zod";
import { isoDate, type DesignMix, type Material, type Truck } from "../master/schemas";
import { bucketsToCubicMeters, cubicMetersToTons, haulQuantity, roundQty, type HaulBasis } from "../units";

/**
 * Stock ledger entries recorded in Phase 3 (docs/SCOPE.md §3).
 *
 * Entries are permanent: once saved they are never edited or deleted (corrections are
 * reversing entries, Phase 4). Each entry stores the conversion factors it was recorded
 * with, so later factor changes never alter past quantities.
 */

export const FIELD_ENTRY_TYPES = ["delivery", "hauling", "feed", "production", "waste", "blending"] as const;
export type FieldEntryType = (typeof FIELD_ENTRY_TYPES)[number];
export type LedgerEntryType = FieldEntryType | "opening" | "adjustment" | "reversal";

export const ENTRY_TYPE_LABELS: Record<LedgerEntryType, string> = {
  opening: "Opening balance",
  adjustment: "Adjustment",
  reversal: "Reversal",
  delivery: "Delivery received",
  hauling: "Hauling",
  feed: "Crusher feed",
  production: "Production",
  waste: "Waste (estimate)",
  blending: "Blending",
};

export const LOADER_FORM_TYPES = ["feed", "production", "waste", "blending"] as const satisfies FieldEntryType[];

/** Q.DR# as printed: trimmed, upper-case, single spaces. */
export function normalizeQdr(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, " ");
}

const text = (max: number) => z.string().trim().max(max).default("");
const required = (label: string, max = 60) =>
  z.string().trim().min(1, `${label} is required.`).max(max, `${label}: at most ${max} characters.`);
const qdr = required("Q.DR#", 30).transform(normalizeQdr);
const positive = (label: string) =>
  z.number({ error: `${label} must be a number.` }).positive(`${label} must be greater than 0.`);
const buckets = z
  .number({ error: "Number of buckets must be a number." })
  .positive("Number of buckets must be greater than 0.")
  .max(10_000, "Number of buckets looks too large.");

/** Entry dates can't be in the future (in Philippine time). */
export function entryDate(today: string) {
  return isoDate.refine((value) => value <= today, "The date can't be in the future.");
}

// ---------- form inputs ----------

export function deliveryInput(today: string) {
  return z.object({
    date: entryDate(today),
    supplierCode: required("Supplier"),
    qdrNumber: qdr,
    plateNumber: required("Plate number", 20).transform((p) => p.toUpperCase().replace(/\s+/g, " ")),
    materialCode: required("Material"),
    quantity: positive("Quantity (cu.m)"),
    remarks: text(200),
  });
}
export type DeliveryInput = z.infer<ReturnType<typeof deliveryInput>>;

export function haulingInput(today: string) {
  return z.object({
    date: entryDate(today),
    customerCode: required("Customer"),
    customerPo: text(40),
    qdrNumber: qdr,
    truckId: required("Truck"),
    materialCode: required("Material"),
    weighbridgeTons: z
      .number({ error: "Weighbridge weight must be a number." })
      .positive("Weighbridge weight must be greater than 0.")
      .nullable(),
    salesOrderId: z.string().trim().max(40).default(""),
    remarks: text(200),
  });
}
export type HaulingInput = z.infer<ReturnType<typeof haulingInput>>;

export function loaderInput(today: string) {
  return z.object({
    date: entryDate(today),
    operatorCode: required("Operator"),
    equipment: text(30),
    materialCode: required("Material"),
    buckets,
    remarks: text(200),
  });
}
export type LoaderInput = z.infer<ReturnType<typeof loaderInput>>;

export function wasteInput(today: string) {
  return z.object({
    date: entryDate(today),
    operatorCode: text(60),
    materialCode: required("Material"),
    quantity: positive("Estimated quantity (cu.m)"),
    remarks: text(200),
  });
}
export type WasteInput = z.infer<ReturnType<typeof wasteInput>>;

export function blendingInput(today: string) {
  return z.object({
    date: entryDate(today),
    operatorCode: required("Operator"),
    equipment: text(30),
    mixCode: required("Design mix"),
    buckets,
    remarks: text(200),
  });
}
export type BlendingInput = z.infer<ReturnType<typeof blendingInput>>;

// ---------- stored entries (without createdAt/createdBy) ----------

interface Base {
  date: string;
  remarks: string;
}

export interface DeliveryEntry extends Base {
  type: "delivery";
  supplierCode: string;
  qdrNumber: string;
  plateNumber: string;
  materialCode: string;
  quantity: number;
}

export interface HaulingEntry extends Base {
  type: "hauling";
  customerCode: string;
  customerPo: string;
  qdrNumber: string;
  haulerCode: string;
  truckId: string;
  plateNumber: string;
  materialCode: string;
  truckVolume: number;
  unitWeight: number;
  weighbridgeTons: number | null;
  basis: HaulBasis;
  variance: number;
  quantity: number;
  /** Optional sales order this haul delivers against ("" when none). */
  salesOrderId: string;
}

export interface LoaderEntry extends Base {
  type: "feed" | "production";
  operatorCode: string;
  equipment: string;
  materialCode: string;
  buckets: number;
  bucketCapacity: number;
  unitWeight: number;
  quantity: number;
}

export interface WasteEntry extends Base {
  type: "waste";
  operatorCode: string;
  materialCode: string;
  quantity: number;
  estimated: true;
}

export interface BlendComponent {
  materialCode: string;
  percent: number;
  quantity: number;
}

export interface BlendingEntry extends Base {
  type: "blending";
  operatorCode: string;
  equipment: string;
  mixCode: string;
  outputMaterial: string;
  buckets: number;
  bucketCapacity: number;
  quantity: number;
  components: BlendComponent[];
}

export interface OpeningEntry {
  type: "opening";
  materialCode: string;
  quantity: number;
  date: string;
  note: string;
}

export type FieldEntry = DeliveryEntry | HaulingEntry | LoaderEntry | WasteEntry | BlendingEntry;
/** An approved quantity correction (e.g. after a stockpile survey). */
export interface AdjustmentEntry {
  type: "adjustment";
  date: string;
  materialCode: string;
  /** Signed: positive adds to stock, negative removes. */
  quantity: number;
  reason: string;
  requestId: string;
  note: string;
}

/** Cancels an earlier entry by applying its stock effect in reverse. */
export interface ReversalEntry {
  type: "reversal";
  date: string;
  reversedEntryId: string;
  reversedType: LedgerEntryType;
  lines: StockDelta[];
  requestId: string;
  note: string;
}

export type LedgerEntry = FieldEntry | OpeningEntry | AdjustmentEntry | ReversalEntry;

export class EntryError extends Error {}

function material(materials: Map<string, Material>, code: string, allowed: Material["type"][], use: string): Material {
  const found = materials.get(code);
  if (!found || !found.active) throw new EntryError(`Material ${code} isn't an active material.`);
  if (!allowed.includes(found.type)) throw new EntryError(`${found.name} can't be used for ${use}.`);
  return found;
}

export function buildDelivery(input: DeliveryInput, materials: Map<string, Material>): DeliveryEntry {
  material(materials, input.materialCode, ["raw"], "deliveries");
  return { type: "delivery", ...input };
}

export function buildHauling(
  input: HaulingInput,
  materials: Map<string, Material>,
  trucks: Map<string, Truck>,
): HaulingEntry {
  const m = material(materials, input.materialCode, ["product", "byproduct", "blended"], "hauling");
  const truck = trucks.get(input.truckId);
  if (!truck || !truck.active) throw new EntryError("Choose an active truck.");
  const haul = haulQuantity({
    truckBodyVolume: truck.bodyVolume,
    unitWeight: m.unitWeight,
    weighbridgeTons: input.weighbridgeTons,
  });
  return {
    type: "hauling",
    date: input.date,
    customerCode: input.customerCode,
    customerPo: input.customerPo,
    qdrNumber: input.qdrNumber,
    haulerCode: truck.haulerCode,
    truckId: input.truckId,
    plateNumber: truck.plateNumber,
    materialCode: m.code,
    truckVolume: truck.bodyVolume,
    unitWeight: m.unitWeight,
    weighbridgeTons: input.weighbridgeTons,
    basis: haul.basis,
    variance: haul.variance,
    quantity: haul.cubicMeters,
    salesOrderId: input.salesOrderId,
    remarks: input.remarks,
  };
}

export function buildLoaderEntry(
  type: "feed" | "production",
  input: LoaderInput,
  materials: Map<string, Material>,
): LoaderEntry {
  const m =
    type === "feed"
      ? material(materials, input.materialCode, ["raw"], "crusher feed")
      : material(materials, input.materialCode, ["product", "byproduct"], "production");
  return {
    type,
    date: input.date,
    operatorCode: input.operatorCode,
    equipment: input.equipment,
    materialCode: m.code,
    buckets: input.buckets,
    bucketCapacity: m.bucketCapacity,
    unitWeight: m.unitWeight,
    quantity: bucketsToCubicMeters(input.buckets, m.bucketCapacity),
    remarks: input.remarks,
  };
}

export function buildWaste(input: WasteInput, materials: Map<string, Material>): WasteEntry {
  material(materials, input.materialCode, ["byproduct"], "a waste estimate");
  return { type: "waste", ...input, estimated: true };
}

/**
 * Blending: the base course produced (buckets × bucket capacity) is split over the
 * mix's components by their volume percentages; each component is taken out of stock.
 */
export function buildBlending(
  input: BlendingInput,
  materials: Map<string, Material>,
  mixes: Map<string, DesignMix>,
): BlendingEntry {
  const mix = mixes.get(input.mixCode);
  if (!mix || !mix.active) throw new EntryError("Choose an active design mix.");
  const output = material(materials, mix.outputMaterial, ["blended"], "blending output");
  const quantity = bucketsToCubicMeters(input.buckets, output.bucketCapacity);
  const components = mix.components.map((c) => {
    material(materials, c.materialCode, ["product", "byproduct"], "blending");
    return { materialCode: c.materialCode, percent: c.percent, quantity: roundQty((quantity * c.percent) / 100) };
  });
  // Rounding remainder goes to the last component so inputs always equal the output exactly.
  const others = components.slice(0, -1).reduce((sum, c) => sum + c.quantity, 0);
  components[components.length - 1].quantity = roundQty(quantity - others);
  return {
    type: "blending",
    date: input.date,
    operatorCode: input.operatorCode,
    equipment: input.equipment,
    mixCode: mix.code,
    outputMaterial: output.code,
    buckets: input.buckets,
    bucketCapacity: output.bucketCapacity,
    quantity,
    components,
    remarks: input.remarks,
  };
}

export interface StockDelta {
  materialCode: string;
  quantity: number;
}

/** How an entry changes stock: positive adds, negative takes out (cu.m). */
export function ledgerDeltas(entry: LedgerEntry): StockDelta[] {
  switch (entry.type) {
    case "opening":
    case "delivery":
    case "production":
    case "waste":
      return [{ materialCode: entry.materialCode, quantity: entry.quantity }];
    case "feed":
    case "hauling":
      return [{ materialCode: entry.materialCode, quantity: -entry.quantity }];
    case "blending":
      return [
        ...entry.components.map((c) => ({ materialCode: c.materialCode, quantity: -c.quantity })),
        { materialCode: entry.outputMaterial, quantity: entry.quantity },
      ];
    case "adjustment":
      return [{ materialCode: entry.materialCode, quantity: entry.quantity }];
    case "reversal":
      return entry.lines;
  }
}

/** The stock effect that reverses an entry. */
export function reversalLines(entry: LedgerEntry): StockDelta[] {
  return ledgerDeltas(entry).map((d) => ({ materialCode: d.materialCode, quantity: -d.quantity }));
}

export function tonsOf(quantity: number, unitWeight: number | undefined): number | null {
  return unitWeight && unitWeight > 0 ? cubicMetersToTons(quantity, unitWeight) : null;
}

/** Q.DR# numbers used by more than one delivery or hauling entry. */
export function duplicateQdrNumbers(entries: object[]): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const entry of entries) {
    const qdrNumber = "qdrNumber" in entry ? entry.qdrNumber : undefined;
    if (typeof qdrNumber !== "string" || !qdrNumber) continue;
    if (seen.has(qdrNumber)) duplicates.add(qdrNumber);
    seen.add(qdrNumber);
  }
  return duplicates;
}
