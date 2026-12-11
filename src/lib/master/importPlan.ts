import { type z } from "zod";
import {
  customerSchema,
  designMixSchema,
  haulerSchema,
  materialSchema,
  openingBalanceId,
  openingBalanceSchema,
  operatorSchema,
  plateId,
  supplierSchema,
  truckSchema,
  type Customer,
  type DesignMix,
  type Hauler,
  type Material,
  type Operator,
  type OpeningBalance,
  type Supplier,
  type Truck,
} from "./schemas";

/**
 * Turns the rows of an import workbook into a validated plan of creates and updates.
 * Pure: no database or Excel access, so it is fully unit-tested.
 */

export type Cell = string | number | boolean | Date | null | undefined;
export type SheetRows = Record<string, Cell>[];

export interface ColumnDef {
  header: string;
  key: string;
  kind: "text" | "number" | "int" | "boolean" | "enum" | "date";
  /** Header shown only to roles that can see costs. */
  costOnly?: boolean;
  note?: string;
}

export const SHEETS = {
  materials: {
    name: "Materials",
    columns: [
      {
        header: "Code",
        key: "code",
        kind: "text",
        note: "Short id, e.g. G1, AGG-34, BOULDERS (capitals, digits, dash)",
      },
      { header: "Name", key: "name", kind: "text", note: 'Display name, e.g. 3/4" Aggregate' },
      { header: "Type", key: "type", kind: "enum", note: "raw, product, byproduct or blended" },
      { header: "MUR Report", key: "murReport", kind: "enum", note: "boulders, rca, aggregates or none" },
      {
        header: "Bucket Capacity (cu.m)",
        key: "bucketCapacity",
        kind: "number",
        note: "cu.m per loader bucket (blank = not encoded in buckets)",
      },
      {
        header: "Unit Weight (t/cu.m)",
        key: "unitWeight",
        kind: "number",
        note: "tons per cu.m (blank = not encoded in tonnes)",
      },
      {
        header: "Standard Cost (PHP/cu.m)",
        key: "standardCost",
        kind: "number",
        costOnly: true,
        note: "Leave blank to keep the current cost",
      },
      { header: "Selling Price (PHP/cu.m)", key: "sellingPrice", kind: "number" },
      { header: "Reorder Point (cu.m)", key: "reorderPoint", kind: "number", note: "Low-stock alert level" },
      {
        header: "Critical Level (cu.m)",
        key: "criticalLevel",
        kind: "number",
        note: "Dangerously low stock (blank = keep the current level)",
      },
      { header: "Active", key: "active", kind: "boolean", note: "Yes or No (blank = Yes)" },
    ],
  },
  designMixes: {
    name: "Design Mixes",
    columns: [
      { header: "Mix Code", key: "code", kind: "text", note: "One row per component; repeat the mix code" },
      { header: "Mix Name", key: "name", kind: "text" },
      { header: "Output Material", key: "outputMaterial", kind: "text", note: "Code of the blended material" },
      { header: "Component Material", key: "materialCode", kind: "text" },
      { header: "Percent (by volume)", key: "percent", kind: "number", note: "Components of a mix must total 100" },
      { header: "Active", key: "active", kind: "boolean" },
    ],
  },
  suppliers: {
    name: "Suppliers",
    columns: [
      { header: "Code", key: "code", kind: "text" },
      { header: "Name", key: "name", kind: "text" },
      { header: "Contact Person", key: "contactPerson", kind: "text" },
      { header: "Phone", key: "phone", kind: "text" },
      { header: "Address", key: "address", kind: "text" },
      { header: "Active", key: "active", kind: "boolean" },
    ],
  },
  haulers: {
    name: "Haulers",
    columns: [
      { header: "Code", key: "code", kind: "text" },
      { header: "Name", key: "name", kind: "text" },
      { header: "Contact Person", key: "contactPerson", kind: "text" },
      { header: "Phone", key: "phone", kind: "text" },
      { header: "Address", key: "address", kind: "text" },
      { header: "Active", key: "active", kind: "boolean" },
    ],
  },
  operators: {
    name: "Operators",
    columns: [
      { header: "Code", key: "code", kind: "text", note: "Short id, e.g. OP-JDC" },
      { header: "Name", key: "name", kind: "text" },
      { header: "Active", key: "active", kind: "boolean" },
    ],
  },
  trucks: {
    name: "Trucks",
    columns: [
      { header: "Plate Number", key: "plateNumber", kind: "text" },
      { header: "Hauler Code", key: "haulerCode", kind: "text" },
      { header: "Body Volume (cu.m)", key: "bodyVolume", kind: "number" },
      { header: "Active", key: "active", kind: "boolean" },
    ],
  },
  customers: {
    name: "Customers",
    columns: [
      { header: "Code", key: "code", kind: "text" },
      { header: "Name", key: "name", kind: "text" },
      { header: "Contact Person", key: "contactPerson", kind: "text" },
      { header: "Phone", key: "phone", kind: "text" },
      { header: "Address", key: "address", kind: "text" },
      { header: "TIN", key: "tin", kind: "text" },
      { header: "Credit Terms (days)", key: "creditTermsDays", kind: "int" },
      { header: "Active", key: "active", kind: "boolean" },
    ],
  },
  customerPrices: {
    name: "Customer Prices",
    columns: [
      {
        header: "Customer Code",
        key: "customerCode",
        kind: "text",
        note: "Listing a customer here replaces all their special prices",
      },
      { header: "Material Code", key: "materialCode", kind: "text" },
      { header: "Price (PHP/cu.m)", key: "price", kind: "number" },
    ],
  },
  openingBalances: {
    name: "Opening Balances",
    columns: [
      { header: "Material Code", key: "materialCode", kind: "text" },
      { header: "Quantity (cu.m)", key: "quantity", kind: "number" },
      { header: "As-of Date", key: "asOfDate", kind: "date", note: "YYYY-MM-DD; one opening balance per material" },
    ],
  },
} as const satisfies Record<string, { name: string; columns: readonly ColumnDef[] }>;

export type SheetKey = keyof typeof SHEETS;

export function normalizeHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

// ---------- cell parsing ----------

function isBlank(value: Cell): boolean {
  return value === null || value === undefined || (typeof value === "string" && value.trim() === "");
}

function toText(value: Cell): string {
  if (isBlank(value)) return "";
  if (value instanceof Date) return toIsoDate(value);
  return String(value).trim();
}

function toIsoDate(date: Date): string {
  // Excel dates arrive as UTC midnight; use the UTC calendar day.
  return date.toISOString().slice(0, 10);
}

function toNumber(value: Cell): number | undefined {
  if (isBlank(value)) return undefined;
  if (typeof value === "number") return value;
  const cleaned = String(value)
    .replace(/[,₱\s]/g, "")
    .replace(/^php/i, "");
  const parsed = Number(cleaned);
  return cleaned === "" ? undefined : parsed;
}

function toBoolean(value: Cell): boolean | string {
  if (isBlank(value)) return true;
  if (typeof value === "boolean") return value;
  const text = String(value).trim().toLowerCase();
  if (["yes", "y", "true", "1", "active"].includes(text)) return true;
  if (["no", "n", "false", "0", "inactive"].includes(text)) return false;
  return `"${String(value)}" is not Yes or No.`;
}

const ENUM_ALIASES: Record<string, Record<string, string>> = {
  type: {
    raw: "raw",
    rawmaterial: "raw",
    product: "product",
    byproduct: "byproduct",
    blended: "blended",
    blend: "blended",
  },
  murReport: {
    boulders: "boulders",
    murboulders: "boulders",
    rca: "rca",
    murrca: "rca",
    aggregates: "aggregates",
    muraggregates: "aggregates",
    none: "none",
    notonamur: "none",
    "": "none",
  },
};

function toEnum(key: string, value: Cell): string {
  const normalized = toText(value)
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  return ENUM_ALIASES[key]?.[normalized] ?? toText(value);
}

export interface RowError {
  sheet: string;
  /** Spreadsheet row number (header is row 1). */
  row: number;
  message: string;
}

interface ParsedRow {
  row: number;
  values: Record<string, unknown>;
  /** False when a cell couldn't be read; the row is then not validated further (one message per problem). */
  readable: boolean;
}

/** Converts raw cells to typed values; returns per-row errors for cells that can't be read. */
export function readRows(sheet: SheetKey, rows: SheetRows, errors: RowError[]): ParsedRow[] {
  const def = SHEETS[sheet];
  const byHeader = new Map<string, ColumnDef>(def.columns.map((c) => [normalizeHeader(c.header), c]));
  const parsed: ParsedRow[] = [];

  // rows[i] is spreadsheet row i + 2; blank rows are {} and are skipped (row numbers stay accurate).
  rows.forEach((raw, index) => {
    if (Object.values(raw).every((cell) => isBlank(cell))) return;
    const row = index + 2;
    const values: Record<string, unknown> = {};
    const errorsBefore = errors.length;
    for (const [header, cell] of Object.entries(raw)) {
      const column = byHeader.get(normalizeHeader(header));
      if (!column) continue;
      switch (column.kind) {
        case "text":
          values[column.key] = toText(cell);
          break;
        case "date":
          values[column.key] = toText(cell);
          break;
        case "enum":
          values[column.key] = toEnum(column.key, cell);
          break;
        case "number":
        case "int": {
          const number = toNumber(cell);
          if (number !== undefined && Number.isNaN(number)) {
            errors.push({ sheet: def.name, row, message: `${column.header}: "${String(cell)}" is not a number.` });
          } else if (number !== undefined) {
            values[column.key] = number;
          }
          break;
        }
        case "boolean": {
          const bool = toBoolean(cell);
          if (typeof bool === "string") errors.push({ sheet: def.name, row, message: `${column.header}: ${bool}` });
          else values[column.key] = bool;
          break;
        }
      }
    }
    if (!("active" in values) && def.columns.some((c) => c.key === "active")) values.active = true;
    parsed.push({ row, values, readable: errors.length === errorsBefore });
  });
  return parsed;
}

// ---------- plan ----------

export interface ExistingData {
  materials: Map<string, Material>;
  materialCosts: Map<string, number>;
  designMixes: Map<string, DesignMix>;
  suppliers: Map<string, Supplier>;
  haulers: Map<string, Hauler>;
  operators: Map<string, Operator>;
  trucks: Map<string, Truck>;
  customers: Map<string, Customer>;
  /** Material codes that already have an opening balance, with its value. */
  openingBalances: Map<string, OpeningBalance>;
}

export function emptyExisting(): ExistingData {
  return {
    materials: new Map(),
    materialCosts: new Map(),
    designMixes: new Map(),
    suppliers: new Map(),
    haulers: new Map(),
    operators: new Map(),
    trucks: new Map(),
    customers: new Map(),
    openingBalances: new Map(),
  };
}

export interface Change<T> {
  record: T;
  /** null = create */
  before: T | null;
}

export interface ImportPlan {
  materials: Change<Material>[];
  materialCosts: Change<{ code: string; standardCost: number }>[];
  designMixes: Change<DesignMix>[];
  suppliers: Change<Supplier>[];
  haulers: Change<Hauler>[];
  operators: Change<Operator>[];
  trucks: Change<Truck>[];
  customers: Change<Customer>[];
  openingBalances: OpeningBalance[];
  unchanged: number;
  errors: RowError[];
}

export interface PlanOptions {
  canSeeCosts: boolean;
  canSetOpeningBalances: boolean;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function sameRecord(a: unknown, b: unknown): boolean {
  return stable(a) === stable(b);
}

function validate<T>(schema: z.ZodType<T>, values: unknown, sheet: string, row: number, errors: RowError[]): T | null {
  const result = schema.safeParse(values);
  if (result.success) return result.data;
  for (const issue of result.error.issues) errors.push({ sheet, row, message: issue.message });
  return null;
}

/** Records keyed by id; a repeated id in the same sheet is an error. */
function uniqueById<T>(
  items: { row: number; record: T }[],
  idOf: (record: T) => string,
  sheet: string,
  label: string,
  errors: RowError[],
): Map<string, { row: number; record: T }> {
  const result = new Map<string, { row: number; record: T }>();
  for (const item of items) {
    const id = idOf(item.record);
    const first = result.get(id);
    if (first) errors.push({ sheet, row: item.row, message: `${label} ${id} is already on row ${first.row}.` });
    else result.set(id, item);
  }
  return result;
}

function classify<T>(
  incoming: Map<string, { row: number; record: T }>,
  existing: Map<string, T>,
  out: Change<T>[],
): number {
  let unchanged = 0;
  for (const [id, { record }] of incoming) {
    const before = existing.get(id) ?? null;
    if (before && sameRecord(before, record)) unchanged += 1;
    else out.push({ record, before });
  }
  return unchanged;
}

export function planImport(
  workbook: Partial<Record<SheetKey, SheetRows>>,
  existing: ExistingData,
  options: PlanOptions,
): ImportPlan {
  const errors: RowError[] = [];
  const plan: ImportPlan = {
    materials: [],
    materialCosts: [],
    designMixes: [],
    suppliers: [],
    haulers: [],
    operators: [],
    trucks: [],
    customers: [],
    openingBalances: [],
    unchanged: 0,
    errors,
  };

  // Materials (+ standard costs)
  const materialRows = readRows("materials", workbook.materials ?? [], errors);
  const materials = uniqueById(
    materialRows.flatMap(({ row, values, readable }) => {
      if (!readable) return [];
      // A sheet without a critical level (older template, or a blank cell) keeps the current one.
      const current = existing.materials.get(String(values.code ?? "").toUpperCase());
      const withLevel =
        values.criticalLevel === undefined && current ? { ...values, criticalLevel: current.criticalLevel } : values;
      const record = validate(materialSchema, withLevel, SHEETS.materials.name, row, errors);
      return record ? [{ row, record }] : [];
    }),
    (m) => m.code,
    SHEETS.materials.name,
    "Material",
    errors,
  );
  plan.unchanged += classify(materials, existing.materials, plan.materials);

  for (const { row, values, readable } of materialRows) {
    if (!readable || values.standardCost === undefined) continue;
    const code = typeof values.code === "string" ? values.code.toUpperCase() : "";
    if (!options.canSeeCosts) {
      errors.push({ sheet: SHEETS.materials.name, row, message: "You can't set standard costs." });
      continue;
    }
    const cost = Number(values.standardCost);
    if (!(cost >= 0)) {
      errors.push({ sheet: SHEETS.materials.name, row, message: "Standard cost can't be negative." });
      continue;
    }
    if (!materials.has(code)) continue;
    const previous = existing.materialCosts.get(code);
    if (previous === cost) continue;
    plan.materialCosts.push({
      record: { code, standardCost: cost },
      before: previous === undefined ? null : { code, standardCost: previous },
    });
  }

  const allMaterials = new Map(existing.materials);
  for (const [code, { record }] of materials) allMaterials.set(code, record);

  // Haulers, suppliers
  const parties = <T extends { code: string }>(
    sheet: "haulers" | "suppliers" | "operators",
    schema: z.ZodType<T>,
    label: string,
  ) =>
    uniqueById(
      readRows(sheet, workbook[sheet] ?? [], errors).flatMap(({ row, values, readable }) => {
        if (!readable) return [];
        const record = validate(schema, values, SHEETS[sheet].name, row, errors);
        return record ? [{ row, record }] : [];
      }),
      (r) => r.code,
      SHEETS[sheet].name,
      label,
      errors,
    );
  const haulers = parties("haulers", haulerSchema, "Hauler");
  plan.unchanged += classify(haulers, existing.haulers, plan.haulers);
  const operators = parties("operators", operatorSchema, "Operator");
  plan.unchanged += classify(operators, existing.operators, plan.operators);
  const suppliers = parties("suppliers", supplierSchema, "Supplier");
  plan.unchanged += classify(suppliers, existing.suppliers, plan.suppliers);

  // Trucks
  const trucks = uniqueById(
    readRows("trucks", workbook.trucks ?? [], errors).flatMap(({ row, values, readable }) => {
      if (!readable) return [];
      const record = validate(truckSchema, values, SHEETS.trucks.name, row, errors);
      if (!record) return [];
      if (!haulers.has(record.haulerCode) && !existing.haulers.has(record.haulerCode)) {
        errors.push({ sheet: SHEETS.trucks.name, row, message: `Hauler ${record.haulerCode} doesn't exist.` });
        return [];
      }
      return [{ row, record }];
    }),
    (t) => plateId(t.plateNumber),
    SHEETS.trucks.name,
    "Truck",
    errors,
  );
  plan.unchanged += classify(trucks, existing.trucks, plan.trucks);

  // Customers and their special prices
  const customerRows = readRows("customers", workbook.customers ?? [], errors);
  const priceRows = readRows("customerPrices", workbook.customerPrices ?? [], errors);
  const pricesByCustomer = new Map<string, Record<string, number>>();
  for (const { row, values, readable } of priceRows) {
    if (!readable) continue;
    const customerCode = String(values.customerCode ?? "").toUpperCase();
    const materialCode = String(values.materialCode ?? "").toUpperCase();
    const price = values.price;
    const sheet = SHEETS.customerPrices.name;
    if (!customerCode || !materialCode || typeof price !== "number") {
      errors.push({ sheet, row, message: "Customer code, material code and price are all required." });
      continue;
    }
    const material = allMaterials.get(materialCode);
    if (!material) {
      errors.push({ sheet, row, message: `Material ${materialCode} doesn't exist.` });
      continue;
    }
    if (material.type === "raw") {
      errors.push({ sheet, row, message: `${materialCode} is a raw material and isn't sold.` });
      continue;
    }
    if (price < 0) {
      errors.push({ sheet, row, message: "Price can't be negative." });
      continue;
    }
    const prices = pricesByCustomer.get(customerCode) ?? {};
    if (materialCode in prices) {
      errors.push({ sheet, row, message: `${customerCode} already has a price for ${materialCode}.` });
      continue;
    }
    prices[materialCode] = price;
    pricesByCustomer.set(customerCode, prices);
  }

  const customers = uniqueById(
    customerRows.flatMap(({ row, values, readable }) => {
      if (!readable) return [];
      const code = String(values.code ?? "").toUpperCase();
      const prices = pricesByCustomer.get(code) ?? existing.customers.get(code)?.prices ?? {};
      const record = validate(customerSchema, { ...values, prices }, SHEETS.customers.name, row, errors);
      return record ? [{ row, record }] : [];
    }),
    (c) => c.code,
    SHEETS.customers.name,
    "Customer",
    errors,
  );
  // Price rows for customers that are not on the Customers sheet update existing customers.
  for (const [code, prices] of pricesByCustomer) {
    if (customers.has(code)) continue;
    const current = existing.customers.get(code);
    if (!current) {
      const row = priceRows.find((r) => String(r.values.customerCode ?? "").toUpperCase() === code)?.row ?? 0;
      const onCustomerSheet = customerRows.some((r) => String(r.values.code ?? "").toUpperCase() === code);
      errors.push({
        sheet: SHEETS.customerPrices.name,
        row,
        message: onCustomerSheet
          ? `Customer ${code} has a problem on the Customers sheet; fix that row first.`
          : `Customer ${code} doesn't exist.`,
      });
      continue;
    }
    customers.set(code, { row: 0, record: { ...current, prices } });
  }
  plan.unchanged += classify(customers, existing.customers, plan.customers);

  // Design mixes (one row per component)
  const mixRows = readRows("designMixes", workbook.designMixes ?? [], errors);
  const mixGroups = new Map<string, ParsedRow[]>();
  for (const parsed of mixRows) {
    const code = String(parsed.values.code ?? "").toUpperCase();
    mixGroups.set(code, [...(mixGroups.get(code) ?? []), parsed]);
  }
  const mixes = new Map<string, { row: number; record: DesignMix }>();
  for (const [code, rows] of mixGroups) {
    if (rows.some((r) => !r.readable)) continue;
    const first = rows[0];
    const sheet = SHEETS.designMixes.name;
    const candidate = {
      code,
      name: first.values.name,
      outputMaterial: first.values.outputMaterial,
      active: first.values.active,
      components: rows.map((r) => ({ materialCode: r.values.materialCode, percent: r.values.percent })),
    };
    const record = validate(designMixSchema, candidate, sheet, first.row, errors);
    if (!record) continue;
    let ok = true;
    const output = allMaterials.get(record.outputMaterial);
    if (output?.type !== "blended") {
      errors.push({
        sheet,
        row: first.row,
        message: `Output material ${record.outputMaterial} must be an existing blended material.`,
      });
      ok = false;
    }
    for (const component of record.components) {
      const material = allMaterials.get(component.materialCode);
      if (!material || (material.type !== "product" && material.type !== "byproduct")) {
        errors.push({
          sheet,
          row: first.row,
          message: `Component ${component.materialCode} must be an existing product or by-product.`,
        });
        ok = false;
      }
    }
    const before = existing.designMixes.get(code);
    if (
      before &&
      (before.outputMaterial !== record.outputMaterial || !sameRecord(before.components, record.components))
    ) {
      errors.push({
        sheet,
        row: first.row,
        message: `Mix ${code} already exists with a different recipe. Recipes can't change; use a new mix code.`,
      });
      ok = false;
    }
    if (ok) mixes.set(code, { row: first.row, record });
  }
  plan.unchanged += classify(mixes, existing.designMixes, plan.designMixes);

  // Opening balances
  const openingRows = readRows("openingBalances", workbook.openingBalances ?? [], errors);
  const seenOpening = new Map<string, number>();
  for (const { row, values, readable } of openingRows) {
    if (!readable) continue;
    const sheet = SHEETS.openingBalances.name;
    if (!options.canSetOpeningBalances) {
      errors.push({ sheet, row, message: "Only an Admin can import opening balances." });
      continue;
    }
    const balance = validate(openingBalanceSchema, values, sheet, row, errors);
    if (!balance) continue;
    if (!allMaterials.has(balance.materialCode)) {
      errors.push({ sheet, row, message: `Material ${balance.materialCode} doesn't exist.` });
      continue;
    }
    const firstRow = seenOpening.get(balance.materialCode);
    if (firstRow) {
      errors.push({ sheet, row, message: `${balance.materialCode} is already on row ${firstRow}.` });
      continue;
    }
    seenOpening.set(balance.materialCode, row);
    const current = existing.openingBalances.get(balance.materialCode);
    if (current) {
      if (sameRecord(current, balance)) plan.unchanged += 1;
      else
        errors.push({
          sheet,
          row,
          message: `${balance.materialCode} already has an opening balance (${current.quantity} cu.m as of ${current.asOfDate}). Use an adjustment to correct it.`,
        });
      continue;
    }
    plan.openingBalances.push(balance);
  }

  errors.sort((a, b) => a.sheet.localeCompare(b.sheet) || a.row - b.row);
  return plan;
}

export function planSize(plan: ImportPlan): number {
  return (
    plan.materials.length +
    plan.materialCosts.length +
    plan.designMixes.length +
    plan.suppliers.length +
    plan.haulers.length +
    plan.operators.length +
    plan.trucks.length +
    plan.customers.length +
    plan.openingBalances.length
  );
}

export { openingBalanceId };
