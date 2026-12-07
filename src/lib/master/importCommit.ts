import type { AuditActor } from "../audit";
import { snakeRow } from "../data/convert";
import { notifyChanged } from "../data/live";
import { rpc } from "../supabase";
import { MASTER, loadCollection, loadOpeningBalances, plain, type MasterKind } from "./data";
import { emptyExisting, type ExistingData, type ImportPlan } from "./importPlan";
import {
  customerSchema,
  designMixSchema,
  haulerSchema,
  materialSchema,
  operatorSchema,
  supplierSchema,
  truckSchema,
} from "./schemas";

/** Reads the current master data straight from the server (an import needs up-to-date data). */
export async function loadExistingData(options: { includeCosts: boolean }): Promise<ExistingData> {
  const existing = emptyExisting();
  const [materials, mixes, suppliers, haulers, operators, trucks, customers, openings, costs] = await Promise.all([
    loadCollection("materials"),
    loadCollection("designMixes"),
    loadCollection("suppliers"),
    loadCollection("haulers"),
    loadCollection("operators"),
    loadCollection("trucks"),
    loadCollection("customers"),
    loadOpeningBalances(),
    options.includeCosts ? loadCollection("materialCosts") : Promise.resolve([]),
  ]);

  for (const d of materials) existing.materials.set(d.id, materialSchema.parse(plain(d.data)));
  for (const d of mixes) existing.designMixes.set(d.id, designMixSchema.parse(plain(d.data)));
  for (const d of suppliers) existing.suppliers.set(d.id, supplierSchema.parse(plain(d.data)));
  for (const d of haulers) existing.haulers.set(d.id, haulerSchema.parse(plain(d.data)));
  for (const d of operators) existing.operators.set(d.id, operatorSchema.parse(plain(d.data)));
  for (const d of trucks) existing.trucks.set(d.id, truckSchema.parse(plain(d.data)));
  for (const d of customers) existing.customers.set(d.id, customerSchema.parse(plain(d.data)));
  for (const d of costs) existing.materialCosts.set(d.id, Number(d.data.standardCost));
  for (const o of openings) {
    existing.openingBalances.set(o.code, { materialCode: o.code, quantity: o.quantity, asOfDate: o.date });
  }
  return existing;
}

/**
 * Applies a plan in one database transaction, in dependency order (materials before costs and
 * mixes, haulers before trucks): either everything is saved or nothing is. Returns the number saved.
 */
export async function commitImport(
  _actor: AuditActor,
  plan: ImportPlan,
  onProgress?: (done: number, total: number) => void,
): Promise<number> {
  const items: { kind: MasterKind; record: Record<string, unknown> }[] = [];
  const push = (kind: MasterKind, changes: { record: object }[]) => {
    for (const change of changes) items.push({ kind, record: snakeRow(change.record) });
  };
  push("materials", plan.materials);
  push("haulers", plan.haulers);
  push("operators", plan.operators);
  push("suppliers", plan.suppliers);
  push("customers", plan.customers);
  push("materialCosts", plan.materialCosts);
  push("trucks", plan.trucks);
  push("designMixes", plan.designMixes);
  const openings = plan.openingBalances.map((b) => ({
    materialCode: b.materialCode,
    quantity: b.quantity,
    asOfDate: b.asOfDate,
  }));
  const total = items.length + openings.length;
  onProgress?.(0, total);
  const saved = await rpc<number>("import_master", { p_items: items, p_openings: openings });
  onProgress?.(saved, total);
  await notifyChanged(...new Set(items.map((i) => MASTER[i.kind].table)), "ledger");
  return saved;
}
