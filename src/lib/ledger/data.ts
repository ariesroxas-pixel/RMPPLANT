"use client";

import { useCallback, useMemo } from "react";
import type { AuditActor } from "../audit";
import { allItems, getItem } from "../data/cache";
import { useLive } from "../data/live";
import { enqueueEntry, useOutbox, type OutboxItem } from "../data/outbox";
import { TIME_ZONE } from "../format";
import { getSupabase } from "../supabase";
import { plain, useCollection } from "../master/data";
import {
  customerSchema,
  designMixSchema,
  haulerSchema,
  materialSchema,
  operatorSchema,
  plateId,
  requestingUnitSchema,
  supplierSchema,
  truckSchema,
  type Customer,
  type DesignMix,
  type Hauler,
  type Material,
  type Operator,
  type RequestingUnit,
  type Supplier,
  type Truck,
} from "../master/schemas";
import type { FieldEntry, LedgerEntryType } from "./entries";

/** Today's date in the Philippines as YYYY-MM-DD. */
export function todayInManila(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(new Date());
}

export interface Masters {
  ready: boolean;
  materials: Map<string, Material>;
  suppliers: Map<string, Supplier>;
  customers: Map<string, Customer>;
  haulers: Map<string, Hauler>;
  trucks: Map<string, Truck>;
  operators: Map<string, Operator>;
  mixes: Map<string, DesignMix>;
  requestingUnits: Map<string, RequestingUnit>;
}

function toMap<T>(records: { id: string; data: Record<string, unknown> }[] | null, parse: (d: unknown) => T) {
  return new Map((records ?? []).map((r) => [r.id, parse(plain(r.data))] as const));
}

/** Master data used by the entry screens (served from the offline cache when needed). */
export function useMasters(): Masters {
  const materials = useCollection("materials", "code");
  const suppliers = useCollection("suppliers", "name");
  const customers = useCollection("customers", "name");
  const haulers = useCollection("haulers", "name");
  const trucks = useCollection("trucks", "plateNumber");
  const operators = useCollection("operators", "name");
  const mixes = useCollection("designMixes", "code");
  const units = useCollection("requestingUnits", "name");

  return useMemo(
    () => ({
      ready: [materials, suppliers, customers, haulers, trucks, operators, mixes, units].every(
        (s) => s.records !== null,
      ),
      materials: toMap(materials.records, (d) => materialSchema.parse(d)),
      suppliers: toMap(suppliers.records, (d) => supplierSchema.parse(d)),
      customers: toMap(customers.records, (d) => customerSchema.parse(d)),
      haulers: toMap(haulers.records, (d) => haulerSchema.parse(d)),
      trucks: new Map(
        (trucks.records ?? []).map((r) => {
          const truck = truckSchema.parse(plain(r.data));
          return [plateId(truck.plateNumber), truck] as const;
        }),
      ),
      operators: toMap(operators.records, (d) => operatorSchema.parse(d)),
      mixes: toMap(mixes.records, (d) => designMixSchema.parse(d)),
      requestingUnits: toMap(units.records, (d) => requestingUnitSchema.parse(d)),
    }),
    [materials, suppliers, customers, haulers, trucks, operators, mixes, units],
  );
}

export function activeOnly<T extends { active: boolean }>(map: Map<string, T>): [string, T][] {
  return [...map.entries()].filter(([, value]) => value.active);
}

export type SyncStatus = "saved" | "waiting" | "rejected";

export interface StoredEntry {
  id: string;
  entry: FieldEntry & { createdByName: string; createdBy: string; createdAt?: string };
  /** True while the entry exists only on this computer (waiting to sync, or refused). */
  pending: boolean;
  status: SyncStatus;
  /** Why the server refused the entry (status "rejected"). */
  error?: string;
}

/** A ledger row as the screens use it: the stored entry plus who saved it and when. */
export function ledgerRowToEntry(row: Record<string, unknown>): Record<string, unknown> & { id: string } {
  return {
    ...(row.entry as Record<string, unknown>),
    id: String(row.id),
    type: row.type,
    date: row.date,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    createdAt: row.created_at,
    requestId: row.request_id ?? undefined,
    reversedEntryId: row.reversed_entry_id ?? undefined,
  };
}

async function loadRecentEntries(types: string[], max: number): Promise<StoredEntry[]> {
  const { data, error } = await getSupabase()
    .from("ledger")
    .select("*")
    .in("type", types)
    .order("date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(max);
  if (error) throw error;
  return (data ?? []).map((row) => {
    const { id, ...entry } = ledgerRowToEntry(row);
    return { id, entry: entry as unknown as StoredEntry["entry"], pending: false, status: "saved" as const };
  });
}

function outboxToStored(item: OutboxItem, userName: string): StoredEntry {
  return {
    id: item.id,
    entry: { ...item.entry, createdBy: item.userId, createdByName: userName, createdAt: item.clientCreatedAt },
    pending: item.status !== "sent",
    status: item.status === "sent" ? "saved" : item.status,
    error: item.error,
  };
}

const recentKey = (types: string, max: number) => `ledgerEntries:${types}:${max}`;

/**
 * Recent entries of the given types, newest first, including this computer's entries that are
 * still waiting to sync (or were refused).
 */
export function useLedgerEntries(types: readonly LedgerEntryType[], max = 200, actor: AuditActor | null = null) {
  const key = types.join(",");
  const load = useCallback(() => loadRecentEntries(key.split(","), max), [key, max]);
  const live = useLive(recentKey(key, max), ["ledger"], load);
  const userId = actor?.uid ?? null;
  const userName = actor?.name ?? "";
  const queued = useOutbox(userId);

  const entries = useMemo(() => {
    if (live.data === null && queued.length === 0) return null;
    const wanted = new Set(key.split(","));
    const saved = live.data ?? [];
    const savedIds = new Set(saved.map((e) => e.id));
    const local = queued
      .filter((i) => wanted.has(i.entry.type) && !savedIds.has(i.id))
      .map((i) => outboxToStored(i, userName));
    return [...local, ...saved].sort(
      (a, b) =>
        b.entry.date.localeCompare(a.entry.date) || String(b.entry.createdAt).localeCompare(String(a.entry.createdAt)),
    );
  }, [live.data, queued, key, userName]);

  return { entries, error: live.error };
}

/**
 * Saves an entry on this computer and sends it when online, so this returns at once. A later
 * refusal by the server shows on the entry as "Not saved" with the reason.
 */
export async function saveEntry(actor: AuditActor, entry: FieldEntry): Promise<string> {
  return enqueueEntry(actor.uid, entry);
}

export interface QdrUse {
  type: LedgerEntryType;
  date: string;
}

/** Other entries that already use this Q.DR# (from the server, or this computer when offline). */
export async function findQdrUses(qdrNumber: string, actor: AuditActor | null = null): Promise<QdrUse[]> {
  const fromDevice = async (): Promise<QdrUse[]> => {
    const recent = (await getItem<StoredEntry[]>("cache", recentKey("delivery,hauling", 200))) ?? [];
    return recent
      .filter((e) => "qdrNumber" in e.entry && e.entry.qdrNumber === qdrNumber)
      .map((e) => ({ type: e.entry.type, date: e.entry.date }));
  };
  const fromQueue = async (): Promise<QdrUse[]> => {
    return (await allItems<OutboxItem>("outbox"))
      .filter(
        (i) =>
          i.status === "waiting" &&
          (!actor || i.userId === actor.uid) &&
          "qdrNumber" in i.entry &&
          i.entry.qdrNumber === qdrNumber,
      )
      .map((i) => ({ type: i.entry.type, date: i.entry.date }));
  };
  const fromServer = async (): Promise<QdrUse[]> => {
    const { data, error } = await getSupabase().from("ledger").select("type, date").eq("qdr_number", qdrNumber);
    if (error) throw error;
    return (data ?? []) as QdrUse[];
  };
  // Offline (or a very slow connection): check what this computer already has.
  const saved = !navigator.onLine
    ? await fromDevice()
    : await Promise.race([
        fromServer(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 4000)),
      ]).catch(fromDevice);
  return [...saved, ...(await fromQueue())];
}
