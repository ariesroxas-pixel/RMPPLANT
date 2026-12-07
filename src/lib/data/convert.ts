/**
 * Database rows use snake_case column names; the app uses camelCase. Only top-level keys are
 * converted: JSON columns (lines, components, prices, allocations, entry) are stored camelCase.
 */

const toCamelKey = (key: string) => key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
const toSnakeKey = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

export function camelRow<T = Record<string, unknown>>(row: Record<string, unknown>): T {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [toCamelKey(k), v])) as T;
}

export function snakeRow(row: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [toSnakeKey(k), v]));
}

export function snakeKey(key: string): string {
  return toSnakeKey(key);
}

/** Milliseconds from an ISO timestamp (undefined when missing). */
export function millis(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : ms;
}
