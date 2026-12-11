import { z } from "zod";
import { isoDate, type DesignMix, type Material, type Truck } from "../master/schemas";
import {
  bucketsToCubicMeters,
  cubicMetersToTons,
  haulQuantity,
  roundQty,
  tonsToCubicMeters,
  type HaulBasis,
} from "../units";

/**
 * Stock ledger entries recorded in Phase 3 (docs/SCOPE.md §3).
 *
 * Entries are permanent: once saved they are never edited or deleted (corrections are
 * reversing entries, Phase 4). Each entry stores the conversion factors it was recorded
 * with, so later factor changes never alter past quantities.
 */

export const FIELD_ENTRY_TYPES = [
  "delivery",
  "hauling",
  "feed",
  "production",
  "waste",
  "blending",
  "issuance",
] as const;
export type FieldEntryType = (typeof FIELD_ENTRY_TYPES)[number];
export type LedgerEntryType = FieldEntryType | "opening" | "adjustment" | "reversal";

export const ENTRY_TYPE_LABELS: Record<LedgerEntryType, string> = {
  opening: "Opening balance",
  adjustment: "Adjustment",
  reversal: "Reversal",
  delivery: "Delivery received",
  hauling: "Customer haul (old)",
  feed: "Hauling to crusher",
  production: "Production output",
  waste: "Waste (estimate)",
  blending: "Blending",
  issuance: "Withdrawal",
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

// ---------- volume: LxWxH or weighbridge ----------

export const VOLUME_METHODS = ["measure", "weighbridge"] as const;
export type VolumeMethod = (typeof VOLUME_METHODS)[number];
export const VOLUME_METHOD_LABELS: Record<VolumeMethod, string> = {
  measure: "L × W × H (truck body)",
  weighbridge: "Weighbridge",
};

const measure3 = (label: string, max: number) =>
  z
    .number({ error: `${label} must be a number.` })
    .positive(`${label} must be greater than 0.`)
    .lt(max, `${label} looks too large.`)
    .nullable()
    .default(null);

/** The fields every LxWxH / weighbridge form shares. */
const volumeFields = {
  volumeMethod: z.enum(VOLUME_METHODS, { error: "Choose how the volume was measured: LxWxH or weighbridge." }),
  length: measure3("Length (m)", 30),
  width: measure3("Width (m)", 10),
  height: measure3("Height (m)", 10),
  emptyWeight: measure3("Weight of empty truck (t)", 200),
  loadedWeight: measure3("Weight with load (t)", 200),
};

function checkVolume(
  v: {
    volumeMethod: VolumeMethod;
    length: number | null;
    width: number | null;
    height: number | null;
    emptyWeight: number | null;
    loadedWeight: number | null;
  },
  ctx: z.RefinementCtx,
) {
  const need = (value: number | null, label: string) => {
    if (value === null) ctx.addIssue({ code: "custom", message: `${label} is required.` });
  };
  if (v.volumeMethod === "measure") {
    need(v.length, "Length (m)");
    need(v.width, "Width (m)");
    need(v.height, "Height (m)");
  } else {
    need(v.emptyWeight, "Weight of empty truck (t)");
    need(v.loadedWeight, "Weight with load (t)");
    if (v.emptyWeight !== null && v.loadedWeight !== null && !(v.loadedWeight > v.emptyWeight))
      ctx.addIssue({ code: "custom", message: "The loaded weight must be more than the empty truck." });
  }
}

export interface MeasuredVolume {
  volumeMethod: VolumeMethod;
  length?: number;
  width?: number;
  height?: number;
  emptyWeight?: number;
  loadedWeight?: number;
  /** Loaded weight − empty truck (t). */
  netWeight?: number;
  /** The material's unit weight (t per cu.m) the net weight was divided by. */
  unitWeight?: number;
}

/**
 * cu.m from L × W × H, or from the weighbridge: (loaded − empty) ÷ unit weight.
 * Returns null while the numbers are incomplete (for the live preview).
 */
export function volumeOf(
  v: {
    volumeMethod: VolumeMethod;
    length: number | null;
    width: number | null;
    height: number | null;
    emptyWeight: number | null;
    loadedWeight: number | null;
  },
  m: Material | undefined,
): { quantity: number; fields: MeasuredVolume } | null {
  if (v.volumeMethod === "measure") {
    if (!(v.length! > 0 && v.width! > 0 && v.height! > 0)) return null;
    return {
      quantity: roundQty(v.length! * v.width! * v.height!),
      fields: { volumeMethod: "measure", length: v.length!, width: v.width!, height: v.height! },
    };
  }
  if (v.emptyWeight === null || v.loadedWeight === null) return null;
  const netWeight = roundQty(v.loadedWeight - v.emptyWeight);
  if (!(netWeight > 0) || !m?.unitWeight) return null;
  return {
    quantity: tonsToCubicMeters(netWeight, m.unitWeight),
    fields: {
      volumeMethod: "weighbridge",
      emptyWeight: v.emptyWeight,
      loadedWeight: v.loadedWeight,
      netWeight,
      unitWeight: m.unitWeight,
    },
  };
}

/** "6 × 2.5 × 1.2 m" or "WB 38.8 − 10 = 28.8 t"; "" for entries typed in cu.m. */
export function describeVolume(e: {
  volumeMethod?: VolumeMethod;
  length?: number | null;
  width?: number | null;
  height?: number | null;
  emptyWeight?: number;
  loadedWeight?: number;
  netWeight?: number;
}): string {
  if (e.volumeMethod === "measure") return `${e.length} × ${e.width} × ${e.height} m`;
  if (e.volumeMethod === "weighbridge") return `WB ${e.loadedWeight} − ${e.emptyWeight} = ${e.netWeight} t`;
  return "";
}

/** Qty / Vol of a withdrawal slip as measured: LxWxH, weighbridge, or (older slips) tonnes / buckets. */
export function slipMeasure(w: IssuanceEntry): string {
  if (w.volumeMethod) return describeVolume(w);
  if (w.method === "buckets") return `${w.buckets} buckets`;
  return w.tons !== undefined ? `${w.tons} t` : "—";
}

function requireVolume(input: Parameters<typeof volumeOf>[0], m: Material) {
  if (input.volumeMethod === "weighbridge" && !m.unitWeight)
    throw new EntryError(`${m.name} has no unit weight, so the weighbridge can't be used. Use L × W × H.`);
  const v = volumeOf(input, m);
  if (!v || !(v.quantity > 0)) throw new EntryError("The volume works out to 0 cu.m. Check the numbers.");
  return v;
}

// ---------- form inputs ----------

/** PO, RS and project PO numbers as typed: trimmed, upper-case, single spaces. */
export function normalizeDocNumber(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, " ");
}

export function deliveryInput(today: string) {
  return z
    .object({
      date: entryDate(today),
      poNumber: required("PO#", 40).transform(normalizeDocNumber),
      supplierCode: required("Supplier"),
      qdrNumber: qdr,
      plateNumber: required("Plate number", 20).transform((p) => p.toUpperCase().replace(/\s+/g, " ")),
      materialCode: required("Material"),
      ...volumeFields,
      remarks: text(200),
    })
    .superRefine(checkVolume);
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

/** Hauling to the crusher: date consumed, material, number of buckets (operator optional). */
export function feedInput(today: string) {
  return z.object({
    date: entryDate(today),
    operatorCode: text(60),
    equipment: text(30),
    materialCode: required("Material"),
    buckets,
    remarks: text(200),
  });
}

// ---------- coded forms: loader bucket forms (F-PR-3.3 / F-PR-3.4), withdrawal slip (F-IM-2.1b) ----------

/** Hour slots as printed on the loader bucket forms; each key is the hour the slot starts ("07" = 7:00am - 8:00am). */
function hourSlots(firstHour: number): { key: string; label: string }[] {
  const label = (h: number) => {
    const hour = h % 12 === 0 ? 12 : h % 12;
    return `${hour}:00${h < 12 ? "am" : "pm"}`;
  };
  return Array.from({ length: 24 }, (_, i) => {
    const h = (firstHour + i) % 24;
    return { key: String(h).padStart(2, "0"), label: `${label(h)} - ${label((h + 1) % 24)}` };
  });
}
/** F-PR-3.3 Loader Bucket Form - Boulders: 7:00am to 7:00am the next day. */
export const BOULDER_SLOTS = hourSlots(7);
/** F-PR-3.4 Loader Bucket Form - Aggregates: 8:00am to 8:00am the next day. */
export const AGGREGATE_SLOTS = hourSlots(8);
const SLOT_KEYS = new Set(BOULDER_SLOTS.map((s) => s.key));
const slotKey = z.string().refine((key) => SLOT_KEYS.has(key), "Unknown hour.");

export function slotLabel(key: string): string {
  return BOULDER_SLOTS.find((s) => s.key === key)?.label ?? key;
}

/** LBB#, LBA# and WS No. as typed: trimmed, upper-case, single spaces. */
export function normalizeFormNumber(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, " ");
}
/** LBB#, LBA# and WS No. are given by the server (PREFIX-000001); blank means "automatic". */
const formNumber = () => text(30).transform(normalizeFormNumber);

/** How the encoder measured a quantity; it's converted to cu.m with the material's factor. */
export const MEASURES = ["buckets", "tonnes"] as const;
export type Measure = (typeof MEASURES)[number];
export const MEASURE_LABELS: Record<Measure, string> = {
  buckets: "Loader bucket",
  tonnes: "Mobile Automation (tonnes)",
};
const measure = z.enum(MEASURES, { error: "Choose loader buckets or tonnes." });

const hourValue = z
  .number({ error: "The quantity per hour must be a number." })
  .min(0, "The quantity per hour can't be negative.")
  .max(1000, "The quantity per hour looks too large.");

/** One hour row of a loader bucket form: buckets, or tonnes when the form was encoded in tonnes. */
export interface HourCount {
  slot: string;
  buckets?: number;
  tons?: number;
  /** Issues during loading (boulders) or remarks (aggregates) for that hour. */
  note: string;
}

/** Conversion factors are optional per material: a material can be encoded only in what it has. */
export function canMeasure(m: Material, how: Measure): boolean {
  return how === "buckets" ? m.bucketCapacity !== null : m.unitWeight !== null;
}

export function bucketCapacityOf(m: Material): number {
  if (m.bucketCapacity === null) {
    throw new EntryError(
      `${m.name} has no bucket capacity. Encode it in tonnes, or ask the Admin to set it in Materials.`,
    );
  }
  return m.bucketCapacity;
}

export function unitWeightOf(m: Material): number {
  if (m.unitWeight === null) {
    throw new EntryError(
      `${m.name} has no unit weight. Encode it in buckets, or ask the Admin to set it in Materials.`,
    );
  }
  return m.unitWeight;
}

/** cu.m for an amount in buckets (× bucket capacity) or tonnes (÷ unit weight). */
export function toCubicMeters(amount: number, how: Measure, m: Material): number {
  return how === "buckets"
    ? bucketsToCubicMeters(amount, bucketCapacityOf(m))
    : tonsToCubicMeters(amount, unitWeightOf(m));
}

function checkHours<T extends { slot: string }>(rows: T[], ctx: z.RefinementCtx) {
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.slot)) ctx.addIssue({ code: "custom", message: "Each hour can appear only once." });
    seen.add(row.slot);
  }
}

/** F-PR-3.3: boulders (or RCA) loaded into the crusher, counted per hour. */
export function boulderFormInput(today: string) {
  return z
    .object({
      formNumber: formNumber(),
      date: entryDate(today),
      operatorCode: required("Operator"),
      equipment: text(30),
      materialCode: required("Material"),
      measure,
      hours: z
        .array(z.object({ slot: slotKey, value: hourValue, note: text(200) }))
        .max(24)
        .superRefine(checkHours),
      remarks: text(200),
    })
    .refine((v) => v.hours.some((h) => h.value > 0), "Enter the quantity for at least one hour.");
}
export type BoulderFormInput = z.infer<ReturnType<typeof boulderFormInput>>;

/** F-PR-3.4: finished aggregates loaded out, full buckets per material per hour. */
export function aggregateFormInput(today: string) {
  return z
    .object({
      formNumber: formNumber(),
      date: entryDate(today),
      operatorCode: required("Operator"),
      equipment: text(30),
      measure,
      hours: z
        .array(
          z.object({
            slot: slotKey,
            counts: z.record(z.string(), hourValue),
            note: text(200),
          }),
        )
        .max(24)
        .superRefine(checkHours),
      remarks: text(200),
    })
    .refine(
      (v) => v.hours.some((h) => Object.values(h.counts).some((n) => n > 0)),
      "Enter the quantity for at least one hour.",
    );
}
export type AggregateFormInput = z.infer<ReturnType<typeof aggregateFormInput>>;

/** F-IM-2.1b Withdrawal Slip (Aggregates): always against an RS/PO; Qty/Vol by L × W × H or weighbridge. */
export function withdrawalSlipInput(today: string) {
  return z
    .object({
      slipNumber: formNumber(),
      date: entryDate(today),
      addressProject: text(150),
      driver: text(100),
      helper: text(100),
      plateNumber: text(20).transform((p) => p.toUpperCase().replace(/\s+/g, " ")),
      ...volumeFields,
      checkedBy: text(100),
      approvedBy: text(100),
      receivedBy: text(100),
      remarks: text(200),
    })
    .superRefine(checkVolume);
}
export type WithdrawalSlipInput = z.infer<ReturnType<typeof withdrawalSlipInput>>;

/** Loader bucket form output measured by Mobile Automation (tonnes from its own system). */
export function tonnesInput(today: string) {
  return z.object({
    date: entryDate(today),
    operatorCode: required("Operator"),
    equipment: text(30),
    materialCode: required("Material"),
    tons: z
      .number({ error: "Tonnes must be a number." })
      .positive("Tonnes must be greater than 0.")
      .max(100_000, "Tonnes looks too large."),
    remarks: text(200),
  });
}
export type TonnesInput = z.infer<ReturnType<typeof tonnesInput>>;

export function issuanceInput(today: string) {
  return z.object({
    date: entryDate(today),
    issuedQty: z
      .number({ error: "Quantity must be a number." })
      .positive("Quantity must be greater than 0.")
      .max(100_000, "Quantity looks too large."),
    slipNumber: text(30),
    plateNumber: text(20).transform((p) => p.toUpperCase().replace(/\s+/g, " ")),
    receivedBy: text(100),
    remarks: text(200),
  });
}
export type IssuanceInput = z.infer<ReturnType<typeof issuanceInput>>;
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
  /** Purchase order the delivery is received against (older entries may have none). */
  poNumber?: string;
  supplierCode: string;
  qdrNumber: string;
  plateNumber: string;
  materialCode: string;
  quantity: number;
  /** How the cu.m was measured (older entries typed the cu.m directly). */
  volumeMethod?: VolumeMethod;
  length?: number;
  width?: number;
  height?: number;
  emptyWeight?: number;
  loadedWeight?: number;
  netWeight?: number;
  unitWeight?: number;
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
  /** How the volume was measured: loader buckets (default) or tonnes. */
  method?: Measure;
  operatorCode: string;
  equipment: string;
  materialCode: string;
  buckets: number | null;
  bucketCapacity: number | null;
  tons?: number;
  /** The material's unit weight when it has one (required for tonnes). */
  unitWeight: number | null;
  quantity: number;
  /** LBB# / LBA# of the coded loader bucket form (older entries have none). */
  formNumber?: string;
  /** Ties the entries of one LBA form together so they share the automatic LBA#. */
  formGroup?: string;
  /** Buckets (or tonnes) per hour as written on the form. */
  hours?: HourCount[];
}

/** A withdrawal of aggregates against one line of an RS (plants) or PO (project sites). */
export interface IssuanceEntry extends Base {
  type: "issuance";
  requisitionId: string;
  docType: "RS" | "PO";
  docNumber: string;
  unitCode: string;
  lineIndex: number;
  materialCode: string;
  unit: "cu.m" | "ton";
  /** Quantity in the RS/PO unit. */
  issuedQty: number;
  /** Set when the unit is tons. */
  unitWeight?: number;
  /** Taken out of stock (cu.m). */
  quantity: number;
  /** WS No. of the withdrawal slip. */
  slipNumber: string;
  /** Body# / Plate#. */
  plateNumber: string;
  receivedBy: string;
  /** How Qty/Vol on the slip was measured: L × W × H or weighbridge (older slips: tonnes or buckets). */
  volumeMethod?: VolumeMethod;
  emptyWeight?: number;
  loadedWeight?: number;
  netWeight?: number;
  /** Older slips; a weighbridge slip is "tonnes" with tons = net weight. */
  method?: Measure;
  /** Qty/Vol in tonnes (÷ unit weight) or loader buckets (× bucket capacity). */
  tons?: number;
  buckets?: number;
  bucketCapacity?: number;
  addressProject?: string;
  driver?: string;
  helper?: string;
  length?: number | null;
  width?: number | null;
  height?: number | null;
  checkedBy?: string;
  approvedBy?: string;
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

export type FieldEntry = DeliveryEntry | HaulingEntry | LoaderEntry | WasteEntry | BlendingEntry | IssuanceEntry;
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
  /** ADJ-000001, given by the server. */
  adjustmentNumber?: string;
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
  const m = material(materials, input.materialCode, ["raw"], "deliveries");
  const { quantity, fields } = requireVolume(input, m);
  return {
    type: "delivery",
    date: input.date,
    poNumber: input.poNumber,
    supplierCode: input.supplierCode,
    qdrNumber: input.qdrNumber,
    plateNumber: input.plateNumber,
    materialCode: m.code,
    ...fields,
    quantity,
    remarks: input.remarks,
  };
}

export function buildHauling(
  input: HaulingInput,
  materials: Map<string, Material>,
  trucks: Map<string, Truck>,
): HaulingEntry {
  const m = material(materials, input.materialCode, ["product", "byproduct", "blended"], "hauling");
  const truck = trucks.get(input.truckId);
  if (!truck || !truck.active) throw new EntryError("Choose an active truck.");
  const unitWeight = unitWeightOf(m);
  const haul = haulQuantity({
    truckBodyVolume: truck.bodyVolume,
    unitWeight,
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
    unitWeight,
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
    method: "buckets",
    date: input.date,
    operatorCode: input.operatorCode,
    equipment: input.equipment,
    materialCode: m.code,
    buckets: input.buckets,
    bucketCapacity: bucketCapacityOf(m),
    unitWeight: m.unitWeight,
    quantity: bucketsToCubicMeters(input.buckets, bucketCapacityOf(m)),
    remarks: input.remarks,
  };
}

/** Loader bucket form output measured by Mobile Automation: tonnes → cu.m by the unit weight. */
export function buildTonnesProduction(input: TonnesInput, materials: Map<string, Material>): LoaderEntry {
  const m = material(materials, input.materialCode, ["product", "byproduct"], "production");
  return {
    type: "production",
    method: "tonnes",
    date: input.date,
    operatorCode: input.operatorCode,
    equipment: input.equipment,
    materialCode: m.code,
    buckets: null,
    bucketCapacity: null,
    tons: input.tons,
    unitWeight: unitWeightOf(m),
    quantity: tonsToCubicMeters(input.tons, unitWeightOf(m)),
    remarks: input.remarks,
  };
}

/** The measured part of a loader entry: buckets × bucket capacity, or tonnes ÷ unit weight. */
function measured(m: Material, how: Measure, amount: number) {
  if (how === "buckets") {
    const bucketCapacity = bucketCapacityOf(m);
    return {
      method: how,
      buckets: amount,
      bucketCapacity,
      unitWeight: m.unitWeight,
      quantity: bucketsToCubicMeters(amount, bucketCapacity),
    };
  }
  const unitWeight = unitWeightOf(m);
  return {
    method: how,
    buckets: null,
    bucketCapacity: null,
    tons: amount,
    unitWeight,
    quantity: tonsToCubicMeters(amount, unitWeight),
  };
}

function newFormGroup(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** F-PR-3.3 → one crusher-feed entry: the day's total, with the hourly counts kept. */
export function buildBoulderForm(input: BoulderFormInput, materials: Map<string, Material>): LoaderEntry {
  const m = material(materials, input.materialCode, ["raw"], "crusher feed");
  const { hours, total } = keptHours(input.hours, input.measure);
  return {
    type: "feed",
    formNumber: input.formNumber,
    date: input.date,
    operatorCode: input.operatorCode,
    equipment: input.equipment,
    materialCode: m.code,
    ...measured(m, input.measure, total),
    hours,
    remarks: input.remarks,
  };
}

/** F-PR-3.4 → one production entry per material that has a quantity, all under the same LBA#. */
export function buildAggregateForm(
  input: AggregateFormInput,
  materials: Map<string, Material>,
  formGroup: string = newFormGroup(),
): LoaderEntry[] {
  const codes = [...new Set(input.hours.flatMap((h) => Object.keys(h.counts)))];
  const entries: LoaderEntry[] = [];
  for (const code of codes) {
    const rows = input.hours.map((h) => ({ slot: h.slot, value: h.counts[code] ?? 0, note: h.note }));
    const { hours, total } = keptHours(rows, input.measure);
    if (!(total > 0)) continue;
    const m = material(materials, code, ["product", "byproduct"], "production");
    entries.push({
      type: "production",
      formNumber: input.formNumber,
      ...(input.formNumber ? {} : { formGroup }),
      date: input.date,
      operatorCode: input.operatorCode,
      equipment: input.equipment,
      materialCode: m.code,
      ...measured(m, input.measure, total),
      hours,
      remarks: input.remarks,
    });
  }
  if (entries.length === 0) throw new EntryError("Enter the quantity for at least one hour.");
  return entries;
}

/** Hours worth keeping (with a quantity or a note), in form order, and their total. */
function keptHours(rows: { slot: string; value: number; note: string }[], how: Measure) {
  const key = how === "buckets" ? "buckets" : "tons";
  const hours: HourCount[] = rows
    .filter((h) => h.value > 0 || h.note)
    .map((h) => ({ slot: h.slot, [key]: roundQty(h.value), note: h.note }));
  const total = roundQty(hours.reduce((sum, h) => sum + (h[key] ?? 0), 0));
  return { hours, total };
}

/** The parts of an RS/PO a withdrawal needs. */
export interface RequisitionRef {
  id: string;
  docType: "RS" | "PO";
  docNumber: string;
  unitCode: string;
  status: string;
  lines: { materialCode: string; unit: "cu.m" | "ton"; quantity: number; description: string }[];
}

/** A withdrawal against one RS/PO line; `remaining` is what's still to issue on that line. */
export function buildIssuance(
  input: IssuanceInput,
  requisition: RequisitionRef,
  lineIndex: number,
  remaining: number,
  materials: Map<string, Material>,
): IssuanceEntry {
  if (requisition.status !== "open") {
    throw new EntryError(`${requisition.docType}# ${requisition.docNumber} is ${requisition.status}.`);
  }
  const line = requisition.lines[lineIndex];
  if (!line) throw new EntryError("That item isn't on the RS/PO.");
  const m = materials.get(line.materialCode);
  if (!m) throw new EntryError(`Material ${line.materialCode} doesn't exist.`);
  if (input.issuedQty > roundQty(remaining) + 0.0005) {
    throw new EntryError(`Only ${roundQty(remaining)} ${line.unit} of ${m.name} is left to issue.`);
  }
  return {
    type: "issuance",
    date: input.date,
    requisitionId: requisition.id,
    docType: requisition.docType,
    docNumber: requisition.docNumber,
    unitCode: requisition.unitCode,
    lineIndex,
    materialCode: line.materialCode,
    unit: line.unit,
    issuedQty: input.issuedQty,
    ...(line.unit === "ton" ? { unitWeight: unitWeightOf(m) } : {}),
    quantity: line.unit === "ton" ? tonsToCubicMeters(input.issuedQty, unitWeightOf(m)) : roundQty(input.issuedQty),
    slipNumber: input.slipNumber,
    plateNumber: input.plateNumber,
    receivedBy: input.receivedBy,
    remarks: input.remarks,
  };
}

/**
 * F-IM-2.1b: one withdrawal slip = one material of an RS/PO line. The volume is L × W × H of the
 * truck body, or the weighbridge net weight ÷ unit weight; stock goes out in cu.m. The RS/PO
 * balance is kept in the line's own unit (a ton line: the net weight, or cu.m × unit weight).
 */
export function buildWithdrawalSlip(
  input: WithdrawalSlipInput,
  requisition: RequisitionRef,
  lineIndex: number,
  remaining: number,
  materials: Map<string, Material>,
): IssuanceEntry {
  const line = requisition.lines[lineIndex];
  const m = line && materials.get(line.materialCode);
  if (!line || !m) throw new EntryError("Choose the material on the RS/PO.");
  const { quantity, fields } = requireVolume(input, m);
  const issuedQty =
    line.unit !== "ton"
      ? quantity
      : fields.volumeMethod === "weighbridge"
        ? fields.netWeight!
        : cubicMetersToTons(quantity, unitWeightOf(m));
  const entry = buildIssuance(
    {
      date: input.date,
      issuedQty,
      slipNumber: input.slipNumber,
      plateNumber: input.plateNumber,
      receivedBy: input.receivedBy,
      remarks: input.remarks,
    },
    requisition,
    lineIndex,
    remaining,
    materials,
  );
  return {
    ...entry,
    ...fields,
    ...(fields.volumeMethod === "weighbridge" ? { method: "tonnes" as const, tons: fields.netWeight } : {}),
    quantity,
    addressProject: input.addressProject,
    driver: input.driver,
    helper: input.helper,
    checkedBy: input.checkedBy,
    approvedBy: input.approvedBy,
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
  const bucketCapacity = bucketCapacityOf(output);
  const quantity = bucketsToCubicMeters(input.buckets, bucketCapacity);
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
    bucketCapacity,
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
    case "issuance":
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

export function tonsOf(quantity: number, unitWeight: number | null | undefined): number | null {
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
