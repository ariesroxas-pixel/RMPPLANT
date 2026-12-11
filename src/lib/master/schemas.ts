import { z } from "zod";

/**
 * Master data definitions (docs/SCOPE.md §2). Used by the forms, the Excel import and the tests.
 * The database checks in supabase/migrations mirror these; change both together.
 */

export const MATERIAL_TYPES = ["raw", "product", "byproduct", "blended"] as const;
export type MaterialType = (typeof MATERIAL_TYPES)[number];
export const MATERIAL_TYPE_LABELS: Record<MaterialType, string> = {
  raw: "Raw material",
  product: "Product",
  byproduct: "By-product",
  blended: "Blended",
};

export const MUR_REPORTS = ["boulders", "rca", "aggregates", "none"] as const;
export type MurReport = (typeof MUR_REPORTS)[number];
export const MUR_REPORT_LABELS: Record<MurReport, string> = {
  boulders: "MUR — Boulders",
  rca: "MUR — RCA",
  aggregates: "MUR — Aggregates",
  none: "Not on a MUR",
};

/** Codes are record keys: upper-case letters, digits, "-", "_" and ".". */
export const CODE_PATTERN = /^[A-Z0-9][A-Z0-9._-]{0,29}$/;

/** "ABC Trucking, Inc." → "ABC-TRUCKING-INC" */
export function suggestCode(name: string): string {
  return name
    .normalize("NFKD")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/g, "");
}

/** Truck plates are stored as entered (upper-case, single spaces); the id drops spaces and dashes. */
export function normalizePlate(plate: string): string {
  return plate.trim().toUpperCase().replace(/\s+/g, " ");
}

export function plateId(plate: string): string {
  return normalizePlate(plate).replace(/[^A-Z0-9]/g, "");
}

const code = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(
    z
      .string()
      .regex(CODE_PATTERN, "Code: use up to 30 capital letters, digits, dash or underscore (for example AGG-34)."),
  );

const name = (label: string) =>
  z.string().trim().min(1, `${label} is required.`).max(100, `${label}: at most 100 characters.`);
const optionalText = (max: number) => z.string().trim().max(max).default("");
const positive = (label: string) =>
  z.number({ error: `${label} must be a number.` }).positive(`${label} must be greater than 0.`);
const nonNegative = (label: string) =>
  z.number({ error: `${label} must be a number.` }).min(0, `${label} can't be negative.`);

export const materialSchema = z.object({
  code,
  name: name("Name"),
  type: z.enum(MATERIAL_TYPES, { error: "Type must be raw, product, byproduct or blended." }),
  murReport: z.enum(MUR_REPORTS, { error: "MUR report must be boulders, rca, aggregates or none." }),
  /** cu.m per loader bucket; optional (blank = this material can't be encoded in buckets). */
  bucketCapacity: positive("Bucket capacity (cu.m per bucket)").nullable().default(null),
  /** Tonnes per cu.m; optional (blank = this material can't be encoded in tonnes). */
  unitWeight: positive("Unit weight (t per cu.m)").nullable().default(null),
  sellingPrice: nonNegative("Selling price"),
  reorderPoint: nonNegative("Reorder point"),
  /** Below this the stock is critical (should be lower than the reorder point). */
  criticalLevel: nonNegative("Critical level").default(0),
  active: z.boolean(),
});
export type Material = z.infer<typeof materialSchema>;

/** Kept in materialCosts/{code}, readable only by roles that may see costs. */
export const materialCostSchema = z.object({
  code,
  standardCost: nonNegative("Standard cost"),
});
export type MaterialCost = z.infer<typeof materialCostSchema>;

export const mixComponentSchema = z.object({
  materialCode: code,
  percent: z.number({ error: "Percent must be a number." }).positive("Percent must be greater than 0.").max(100),
});
export type MixComponent = z.infer<typeof mixComponentSchema>;

export const PERCENT_TOLERANCE = 0.01;

export const designMixSchema = z
  .object({
    code,
    name: name("Name"),
    outputMaterial: code,
    components: z.array(mixComponentSchema).min(1, "Add at least one component.").max(6, "At most 6 components."),
    active: z.boolean(),
  })
  .superRefine((mix, ctx) => {
    const total = mix.components.reduce((sum, c) => sum + c.percent, 0);
    if (Math.abs(total - 100) > PERCENT_TOLERANCE) {
      ctx.addIssue({
        code: "custom",
        path: ["components"],
        message: `Percentages must add up to 100 (now ${Math.round(total * 100) / 100}).`,
      });
    }
    const codes = mix.components.map((c) => c.materialCode);
    if (new Set(codes).size !== codes.length) {
      ctx.addIssue({ code: "custom", path: ["components"], message: "Each material can appear only once." });
    }
  });
export type DesignMix = z.infer<typeof designMixSchema>;

const contactFields = {
  contactPerson: optionalText(100),
  phone: optionalText(40),
  address: optionalText(200),
};

export const supplierSchema = z.object({ code, name: name("Name"), ...contactFields, active: z.boolean() });
export type Supplier = z.infer<typeof supplierSchema>;

export const haulerSchema = z.object({ code, name: name("Name"), ...contactFields, active: z.boolean() });
export type Hauler = z.infer<typeof haulerSchema>;

/** Loader operators named on the loader bucket form (they don't sign in). */
export const operatorSchema = z.object({ code, name: name("Name"), active: z.boolean() });
export type Operator = z.infer<typeof operatorSchema>;

/** Who withdraws aggregates: plants (requisition slip, RS) or project sites (purchase order, PO). */
export const REQUESTING_UNIT_KINDS = ["plant", "project"] as const;
export const requestingUnitSchema = z.object({
  code,
  name: name("Name"),
  kind: z.enum(REQUESTING_UNIT_KINDS, { error: "Choose plant or project site." }),
  active: z.boolean(),
});
export type RequestingUnit = z.infer<typeof requestingUnitSchema>;

export const customerSchema = z.object({
  code,
  name: name("Name"),
  ...contactFields,
  tin: optionalText(30),
  creditTermsDays: z
    .number({ error: "Credit terms must be a number of days." })
    .int("Credit terms must be whole days.")
    .min(0, "Credit terms can't be negative.")
    .max(365, "Credit terms: at most 365 days."),
  /** Customer-specific selling prices (₱ per cu.m) by material code; otherwise the standard price applies. */
  prices: z.record(code, nonNegative("Price")).default({}),
  active: z.boolean(),
});
export type Customer = z.infer<typeof customerSchema>;

export const truckSchema = z.object({
  plateNumber: z
    .string()
    .trim()
    .min(2, "Plate number is required.")
    .max(20)
    .transform(normalizePlate)
    .refine((plate) => plateId(plate).length >= 2, "Plate number needs letters or digits."),
  haulerCode: code,
  bodyVolume: positive("Body volume (cu.m)"),
  /** Body inside dimensions (m), so L × W × H fills in by itself on delivery and WS forms. */
  bodyLength: positive("Body length (m)").max(30, "Body length looks too large.").nullable().optional(),
  bodyWidth: positive("Body width (m)").max(10, "Body width looks too large.").nullable().optional(),
  bodyHeight: positive("Body height (m)").max(10, "Body height looks too large.").nullable().optional(),
  active: z.boolean(),
});
export type Truck = z.infer<typeof truckSchema>;

/** YYYY-MM-DD, a real calendar date. */
export const isoDate = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD.")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, "Not a real date.");

export const openingBalanceSchema = z.object({
  materialCode: code,
  quantity: nonNegative("Quantity (cu.m)"),
  asOfDate: isoDate,
});
export type OpeningBalance = z.infer<typeof openingBalanceSchema>;

export function openingBalanceId(materialCode: string): string {
  return `opening-${materialCode}`;
}

/** First readable message from a failed validation. */
export function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Invalid value.";
}

export function allIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => issue.message);
}
