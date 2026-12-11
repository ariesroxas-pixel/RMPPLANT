import { useCallback } from "react";
import type { AuditActor } from "../audit";
import { camelRow, snakeRow } from "../data/convert";
import { notifyChanged, selectAll, useLive } from "../data/live";
import { friendlyError } from "../format";
import { getSupabase, rpc } from "../supabase";
import {
  plateId,
  type Customer,
  type DesignMix,
  type Hauler,
  type Material,
  type Operator,
  type MaterialCost,
  type RequestingUnit,
  type Supplier,
  type Truck,
} from "./schemas";

/** Master data tables. `entityType` names the record in the audit log. */
export const MASTER = {
  materials: { table: "materials", entityType: "material", label: "material" },
  materialCosts: { table: "material_costs", entityType: "materialCost", label: "standard cost" },
  designMixes: { table: "design_mixes", entityType: "designMix", label: "design mix" },
  suppliers: { table: "suppliers", entityType: "supplier", label: "supplier" },
  haulers: { table: "haulers", entityType: "hauler", label: "hauler" },
  operators: { table: "operators", entityType: "operator", label: "operator" },
  trucks: { table: "trucks", entityType: "truck", label: "truck" },
  customers: { table: "customers", entityType: "customer", label: "customer" },
  requestingUnits: { table: "requesting_units", entityType: "requestingUnit", label: "requesting unit" },
} as const;

export type MasterKind = keyof typeof MASTER;

export interface MasterRecordMap {
  materials: Material;
  materialCosts: MaterialCost;
  designMixes: DesignMix;
  suppliers: Supplier;
  haulers: Hauler;
  operators: Operator;
  trucks: Truck;
  customers: Customer;
  requestingUnits: RequestingUnit;
}

export function masterId<K extends MasterKind>(kind: K, record: MasterRecordMap[K]): string {
  if (kind === "trucks") return plateId((record as Truck).plateNumber);
  return (record as { code: string }).code;
}

/** Saves one master record (create or update); the database writes the audit entry. */
export async function saveMaster<K extends MasterKind>(
  _actor: AuditActor,
  kind: K,
  record: MasterRecordMap[K],
  _before: Record<string, unknown> | null,
): Promise<void> {
  await rpc("save_master", { p_kind: kind, p_record: snakeRow(record) });
  await notifyChanged(MASTER[kind].table);
}

/** Saves a material and (for roles that see costs) its standard cost. */
export async function saveMaterial(
  actor: AuditActor,
  material: Material,
  before: Record<string, unknown> | null,
  cost: { standardCost: number; before: Record<string, unknown> | null } | null,
): Promise<void> {
  const items: { kind: MasterKind; record: Record<string, unknown> }[] = [
    { kind: "materials", record: snakeRow(material) },
  ];
  if (cost && (cost.before === null || cost.before.standardCost !== cost.standardCost)) {
    items.push({ kind: "materialCosts", record: snakeRow({ code: material.code, standardCost: cost.standardCost }) });
  }
  void actor;
  void before;
  // Only Admin/Manager change costs; import_master (Admin/Manager) saves both in one transaction.
  if (items.length === 1) await rpc("save_master", { p_kind: "materials", p_record: items[0].record });
  else await rpc("import_master", { p_items: items, p_openings: [] });
  await notifyChanged("materials", "material_costs");
}

/**
 * Waits for a save: `onSaved` runs once the database has accepted it (the form then closes),
 * `onFailed` gets a readable reason otherwise (the form stays open so nothing typed is lost).
 * Master data changes need a connection; only field entries are queued offline.
 */
export function saveThen(save: Promise<unknown>, onSaved: () => void, onFailed: (message: string) => void): void {
  save.then(onSaved, (err: unknown) => onFailed(friendlyError(err)));
}

export interface StoredRecord {
  id: string;
  data: Record<string, unknown>;
}

export interface CollectionState {
  records: StoredRecord[] | null;
  error: string | null;
}

/** Old collection names used by the screens → table, key column and sort column. */
const COLLECTIONS: Record<string, { table: string; key: string; order?: string }> = {
  materials: { table: "materials", key: "code", order: "code" },
  materialCosts: { table: "material_costs", key: "code", order: "code" },
  designMixes: { table: "design_mixes", key: "code", order: "code" },
  suppliers: { table: "suppliers", key: "code", order: "name" },
  haulers: { table: "haulers", key: "code", order: "name" },
  operators: { table: "operators", key: "code", order: "name" },
  trucks: { table: "trucks", key: "id", order: "plate_number" },
  customers: { table: "customers", key: "code", order: "name" },
  requestingUnits: { table: "requesting_units", key: "code", order: "name" },
};

export async function loadCollection(name: string): Promise<StoredRecord[]> {
  const spec = COLLECTIONS[name];
  if (!spec) throw new Error(`Unknown collection ${name}`);
  const rows = await selectAll<Record<string, unknown>>((from, to) => {
    let q = getSupabase().from(spec.table).select("*");
    if (spec.order) q = q.order(spec.order);
    return q.order(spec.key).range(from, to);
  });
  return rows.map((row) => ({ id: String(row[spec.key]), data: camelRow(row) }));
}

/** Live list of a master table (served from the device's copy when there is no connection). */
export function useCollection(name: string, _sortField?: string, enabled = true): CollectionState {
  const load = useCallback(() => loadCollection(name), [name]);
  const spec = COLLECTIONS[name];
  const state = useLive(`collection:${name}`, [spec?.table ?? name], load, enabled);
  return { records: state.data, error: state.error };
}

export interface OpeningBalanceRow {
  code: string;
  quantity: number;
  date: string;
}

export async function loadOpeningBalances(): Promise<OpeningBalanceRow[]> {
  const { data, error } = await getSupabase()
    .from("ledger")
    .select("material_code, date, entry")
    .eq("type", "opening")
    .order("material_code");
  if (error) throw error;
  return (data ?? []).map((r) => ({
    code: String(r.material_code),
    quantity: Number((r.entry as { quantity: number }).quantity),
    date: String(r.date),
  }));
}

export function useOpeningBalances(): LiveStateLike<OpeningBalanceRow[]> {
  return useLive("openingBalances", ["ledger"], loadOpeningBalances);
}

type LiveStateLike<T> = { data: T | null; error: string | null };

/** Strips bookkeeping so a stored record can be compared with or fed into a form. */
export function plain(data: Record<string, unknown> | undefined | null): Record<string, unknown> | null {
  if (!data) return null;
  const { createdAt, createdBy, updatedAt, updatedBy, id, ...rest } = data;
  void createdAt;
  void createdBy;
  void updatedAt;
  void updatedBy;
  void id;
  return rest;
}

/** Admin only: changes a material's code in every record that uses it (server checks the role). */
export async function renameMaterialCode(oldCode: string, newCode: string): Promise<void> {
  await rpc("rename_material_code", { p_old: oldCode, p_new: newCode });
  await notifyChanged(
    "materials",
    "material_costs",
    "design_mixes",
    "ledger",
    "purchase_orders",
    "requisitions",
    "adjustment_requests",
    "periods",
    "sales_orders",
    "invoices",
    "customers",
  );
}
