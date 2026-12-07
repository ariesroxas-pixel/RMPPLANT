export interface AuditActor {
  uid: string;
  name: string;
}

export interface AuditInput {
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

/** Fields that describe the write itself and are not useful in a before/after comparison. */
const BOOKKEEPING_FIELDS = new Set(["auditId", "updatedAt", "updatedBy", "createdAt", "createdBy"]);

export function stripBookkeeping(data: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!data) return null;
  return Object.fromEntries(Object.entries(data).filter(([key]) => !BOOKKEEPING_FIELDS.has(key)));
}

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

/** Lists the fields whose values differ between two versions of a record. */
export function diffFields(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
): FieldChange[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys]
    .sort()
    .filter((field) => JSON.stringify(before?.[field]) !== JSON.stringify(after?.[field]))
    .map((field) => ({ field, before: before?.[field] ?? null, after: after?.[field] ?? null }));
}
