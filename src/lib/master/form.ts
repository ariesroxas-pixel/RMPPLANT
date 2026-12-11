import type { z } from "zod";

/** Number inputs keep their text while typing; an empty box becomes NaN so validation reports it. */
export function toNumber(text: string): number {
  const cleaned = text.replace(/[,₱\s]/g, "");
  return cleaned === "" ? Number.NaN : Number(cleaned);
}

/** Blank → null (an optional number field left empty). */
export function optionalNumber(text: string): number | null {
  return text.trim() === "" ? null : toNumber(text);
}

export function numberText(value: number | undefined | null): string {
  return value === undefined || value === null || Number.isNaN(value) ? "" : String(value);
}

export type Validated<T> = { ok: true; value: T } | { ok: false; errors: string[] };

export function validateForm<T>(schema: z.ZodType<T>, values: unknown): Validated<T> {
  const result = schema.safeParse(values);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, errors: [...new Set(result.error.issues.map((i) => i.message))] };
}

const peso = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" });
const quantity = new Intl.NumberFormat("en-PH", { maximumFractionDigits: 3 });

export function formatPeso(value: number | undefined | null): string {
  return value === undefined || value === null ? "—" : peso.format(value);
}

export function formatQty(value: number | undefined | null): string {
  return value === undefined || value === null ? "—" : quantity.format(value);
}
