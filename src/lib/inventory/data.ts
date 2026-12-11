"use client";

import { useCallback, useMemo } from "react";
import type { AuditActor } from "../audit";
import { camelRow, millis } from "../data/convert";
import { notifyChanged, selectAll, useLive } from "../data/live";
import { useOutbox } from "../data/outbox";
import { getSupabase, rpc } from "../supabase";
import type { LedgerEntry, LedgerEntryType, StockDelta } from "../ledger/entries";
import { ledgerRowToEntry } from "../ledger/data";
import {
  addMonths,
  applyEntries,
  monthEnd,
  monthStart,
  type Balances,
  type DatedEntry,
  type Month,
  type PeriodState,
} from "./balances";

// ---------- ledger reads ----------

export interface LedgerRow extends DatedEntry {
  entry: LedgerEntry & { createdByName?: string };
  pending: boolean;
  /** Server time the entry was recorded (ms), when known. */
  recordedAt?: number;
  /** Device time the entry was typed (ms), when known. */
  typedAt?: number;
}

function toRow(row: Record<string, unknown>): LedgerRow {
  const { id, ...entry } = ledgerRowToEntry(row);
  return {
    id,
    entry: entry as unknown as LedgerRow["entry"],
    pending: false,
    recordedAt: millis(row.created_at),
    typedAt: millis(row.client_created_at),
  };
}

async function loadLedger(from: string | null, to: string | null): Promise<LedgerRow[]> {
  const rows = await selectAll<Record<string, unknown>>((start, end) => {
    let q = getSupabase().from("ledger").select("*");
    if (from) q = q.gte("date", from);
    if (to) q = q.lte("date", to);
    return q.order("date").order("created_at").order("id").range(start, end);
  });
  return rows.map(toRow);
}

/**
 * Ledger entries dated on/after `fromDate` (all entries when null), kept up to date. Includes
 * this computer's entries that are still waiting to sync.
 */
export function useLedgerSince(fromDate: string | null, enabled = true) {
  const load = useCallback(() => loadLedger(fromDate, null), [fromDate]);
  const live = useLive(`ledgerSince:${fromDate ?? "all"}`, ["ledger"], load, enabled);
  const queued = useOutbox();

  const rows = useMemo(() => {
    if (live.data === null) return null;
    const savedIds = new Set(live.data.map((r) => r.id));
    const local: LedgerRow[] = queued
      .filter((i) => i.status === "waiting" && !savedIds.has(i.id) && (!fromDate || i.entry.date >= fromDate))
      .map((i) => ({
        id: i.id,
        entry: i.entry as LedgerRow["entry"],
        pending: true,
        typedAt: millis(i.clientCreatedAt),
      }));
    if (local.length === 0) return live.data;
    return [...live.data, ...local].sort((a, b) => a.entry.date.localeCompare(b.entry.date));
  }, [live.data, queued, fromDate]);

  return { rows, error: live.error };
}

export async function loadEntriesBetween(from: string | null, to: string): Promise<LedgerRow[]> {
  return loadLedger(from, to);
}

async function loadFirstMonth(): Promise<{ month: Month | null }> {
  const { data, error } = await getSupabase().from("ledger").select("date").order("date").limit(1);
  if (error) throw error;
  return { month: data && data.length > 0 ? String(data[0].date).slice(0, 7) : null };
}

/** Month of the earliest ledger entry, or null when the ledger is empty. */
export function useFirstActivityMonth(): Month | null | undefined {
  // Wrapped so an empty ledger (no month yet) still counts as loaded.
  const live = useLive("firstActivityMonth:v2", ["ledger"], loadFirstMonth);
  return live.data === null ? undefined : live.data.month;
}

// ---------- periods ----------

export interface PeriodDoc extends PeriodState {
  balances: Balances;
  entryCount: number;
  closedByName: string;
  closedAt: string | null;
  reopenedByName: string | null;
  reopenedAt: string | null;
}

async function loadPeriods(): Promise<PeriodDoc[]> {
  const { data, error } = await getSupabase().from("periods").select("*").order("month");
  if (error) throw error;
  return (data ?? []).map((row) => camelRow<PeriodDoc>(row));
}

export function usePeriods() {
  const live = useLive("periods", ["periods"], loadPeriods);
  return { periods: live.data, error: live.error };
}

/**
 * Balances at the end of the month before `month`: the latest closing snapshot before the
 * month plus the entries after it (nothing can be dated on or before a closed month), or
 * the whole ledger when no month before it is closed.
 */
export async function balancesBefore(month: Month, periods: PeriodDoc[]): Promise<Balances> {
  const previousMonth = addMonths(month, -1);
  const snapshot = periods
    .filter((p) => p.status === "closed" && p.month <= previousMonth)
    .reduce<PeriodDoc | null>((latest, p) => (latest && latest.month > p.month ? latest : p), null);
  if (snapshot?.month === previousMonth) return snapshot.balances;
  const from = snapshot ? monthStart(addMonths(snapshot.month, 1)) : null;
  const before = await loadEntriesBetween(from, monthEnd(previousMonth));
  return applyEntries(snapshot ? { ...snapshot.balances } : {}, before);
}

export async function closePeriod(_actor: AuditActor, month: Month, balances: Balances, entryCount: number) {
  await rpc("close_period", { p_month: month, p_balances: balances, p_entry_count: entryCount });
  await notifyChanged("periods");
}

export async function reopenPeriod(_actor: AuditActor, month: Month) {
  await rpc("reopen_period", { p_month: month });
  await notifyChanged("periods");
}

// ---------- adjustment and reversal requests ----------

export const ADJUSTMENT_REASONS = [
  { value: "survey", label: "Stockpile survey / count" },
  { value: "waste-trueup", label: "Waste estimate true-up" },
  { value: "measurement", label: "Measurement correction" },
  { value: "spillage", label: "Spillage" },
  { value: "damage", label: "Damaged / contaminated" },
  { value: "entry-error", label: "Wrong entry (encoding error)" },
  { value: "other", label: "Other" },
] as const;

export type RequestStatus = "pending" | "approved" | "rejected" | "cancelled";

export type RequestKind = "adjustment" | "reversal" | "void" | "edit" | "document-void" | "document-edit";
export type DocumentKind = "purchaseOrder" | "requisition";

export interface AdjustmentRequest {
  id: string;
  kind: RequestKind;
  mode: "change" | "count" | "reversal" | "void" | "edit";
  materialCode: string;
  quantity: number;
  countedQuantity: number | null;
  bookQuantity: number | null;
  reason: string;
  notes: string;
  entryId: string;
  entryType: LedgerEntryType | "";
  entrySummary: string;
  lines: StockDelta[];
  status: RequestStatus;
  requestedBy: string;
  requestedByName: string;
  requestedAt: string | null;
  decidedBy: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string;
  ledgerEntryId: string | null;
  /** Entries a void/edit replaces (older reversal requests use entryId only). */
  entryIds: string[];
  /** Corrected entries (edit) or the changed document (document-edit). */
  payload: unknown;
  docKind: DocumentKind | null;
  docId: string | null;
  /** ADJ-000001 series number of a stock adjustment. */
  number: string | null;
}

async function loadRequests(): Promise<AdjustmentRequest[]> {
  const { data, error } = await getSupabase()
    .from("adjustment_requests")
    .select("*")
    .order("requested_at", { ascending: false })
    .limit(200);
  if (error) throw error;
  return (data ?? []).map((row) => {
    const r = camelRow<AdjustmentRequest>(row);
    return {
      ...r,
      materialCode: r.materialCode ?? "",
      entryId: r.entryId ?? "",
      quantity: Number(r.quantity),
      countedQuantity: r.countedQuantity === null ? null : Number(r.countedQuantity),
      bookQuantity: r.bookQuantity === null ? null : Number(r.bookQuantity),
      entryIds: r.entryIds?.length ? r.entryIds : r.entryId ? [r.entryId] : [],
    };
  });
}

export function useAdjustmentRequests(enabled = true) {
  const live = useLive("adjustmentRequests", ["adjustment_requests"], loadRequests, enabled);
  return { requests: live.data, error: live.error };
}

export type NewRequest = Pick<
  AdjustmentRequest,
  | "kind"
  | "mode"
  | "materialCode"
  | "quantity"
  | "countedQuantity"
  | "bookQuantity"
  | "reason"
  | "notes"
  | "entryId"
  | "entryType"
  | "entrySummary"
  | "lines"
>;

export async function submitRequest(_actor: AuditActor, request: NewRequest, summary: string) {
  await rpc("submit_adjustment_request", {
    p: {
      ...request,
      entryId: request.entryId || null,
      materialCode: request.materialCode || null,
      summary,
    },
  });
  await notifyChanged("adjustment_requests");
}

/** Approve (the database writes the ledger entry) or reject a request. */
export async function decideRequest(
  _actor: AuditActor,
  request: AdjustmentRequest,
  decision: "approved" | "rejected",
  note: string,
) {
  await rpc("decide_adjustment_request", { p_id: request.id, p_decision: decision, p_note: note });
  await notifyChanged("adjustment_requests", "ledger", "purchase_orders", "requisitions");
}

export async function withdrawRequest(_actor: AuditActor, request: AdjustmentRequest) {
  await rpc("withdraw_adjustment_request", { p_id: request.id });
  await notifyChanged("adjustment_requests");
}

export { monthStart, monthEnd };
