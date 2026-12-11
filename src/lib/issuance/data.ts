"use client";

import { useMemo } from "react";
import { camelRow } from "../data/convert";
import { notifyChanged, selectAll, useLive } from "../data/live";
import { useOutbox } from "../data/outbox";
import type { IssuanceEntry, RequisitionRef } from "../ledger/entries";
import { roundQty } from "../units";
import { getSupabase, rpc } from "../supabase";
import type { DocStatus } from "../receiving/data";

/**
 * Issuance: aggregates withdrawn against a requisition slip (RS, from the Batching Plant,
 * Asphalt Plant or Concrete Product Solutions) or a purchase order (PO, from a project site).
 * Withdrawals may be partial; each one takes stock out and reduces what's left on the line.
 */

export type DocType = "RS" | "PO";
export const DOC_TYPE_LABELS: Record<DocType, string> = {
  RS: "Requisition slip (RS)",
  PO: "Purchase order (PO)",
};

export interface RequisitionLine {
  materialCode: string;
  description: string;
  quantity: number;
  unit: "cu.m" | "ton";
}

export interface Requisition extends RequisitionRef {
  date: string;
  dateNeeded: string | null;
  requestedBy: string;
  approvedBy: string;
  /** Address / project, shown on the withdrawal slip. */
  project: string;
  lines: RequisitionLine[];
  status: DocStatus;
  notes: string;
  createdByName: string;
  createdAt: string;
}

async function loadRequisitions(): Promise<Requisition[]> {
  const rows = await selectAll<Record<string, unknown>>((from, to) =>
    getSupabase()
      .from("requisitions")
      .select("*")
      .order("date", { ascending: false })
      .order("doc_number")
      .range(from, to),
  );
  return rows.map((row) => {
    const r = camelRow<Requisition>(row);
    return {
      ...r,
      project: r.project ?? "",
      lines: (r.lines ?? []).map((l) => ({ ...l, quantity: Number(l.quantity) })),
    };
  });
}

/** All RS/POs, newest first (kept on this computer for offline withdrawals). */
export function useRequisitions(enabled = true) {
  const live = useLive("requisitions", ["requisitions"], loadRequisitions, enabled);
  return { requisitions: live.data, error: live.error };
}

export interface NewRequisition {
  id?: string;
  docType: DocType;
  docNumber: string;
  unitCode: string;
  date: string;
  dateNeeded: string;
  requestedBy: string;
  approvedBy: string;
  project: string;
  lines: RequisitionLine[];
  notes: string;
}

export async function saveRequisition(r: NewRequisition): Promise<string> {
  const id = await rpc<string>("save_requisition", { p: r });
  await notifyChanged("requisitions");
  return id;
}

export async function setRequisitionStatus(id: string, status: DocStatus): Promise<void> {
  await rpc("set_requisition_status", { p_id: id, p_status: status });
  await notifyChanged("requisitions");
}

export interface Withdrawal {
  id: string;
  entry: IssuanceEntry & { createdByName?: string };
  pending: boolean;
}

async function loadWithdrawals(): Promise<{ rows: Withdrawal[]; reversed: string[] }> {
  const [rows, reversals] = await Promise.all([
    selectAll<Record<string, unknown>>((from, to) =>
      getSupabase()
        .from("ledger")
        .select("id, date, entry, created_by_name")
        .eq("type", "issuance")
        .order("date", { ascending: false })
        .order("id")
        .range(from, to),
    ),
    selectAll<{ reversed_entry_id: string }>((from, to) =>
      getSupabase()
        .from("ledger")
        .select("reversed_entry_id")
        .eq("type", "reversal")
        .eq("entry->>reversedType", "issuance")
        .order("id")
        .range(from, to),
    ),
  ]);
  return {
    rows: rows.map((r) => ({
      id: String(r.id),
      entry: { ...(r.entry as IssuanceEntry), date: String(r.date), createdByName: String(r.created_by_name ?? "") },
      pending: false,
    })),
    reversed: reversals.map((r) => r.reversed_entry_id),
  };
}

/** Every withdrawal (not reversed), plus this user's withdrawals still waiting to sync. */
export function useWithdrawals(enabled = true) {
  const live = useLive("allWithdrawals", ["ledger"], loadWithdrawals, enabled);
  const queued = useOutbox();
  const withdrawals = useMemo(() => {
    if (!live.data) return null;
    const reversed = new Set(live.data.reversed);
    const saved = live.data.rows.filter((w) => !reversed.has(w.id));
    const ids = new Set(saved.map((w) => w.id));
    const waiting = queued
      .filter((i) => i.status === "waiting" && i.entry.type === "issuance" && !ids.has(i.id))
      .map((i): Withdrawal => ({ id: i.id, entry: i.entry as IssuanceEntry, pending: true }));
    return [...waiting, ...saved];
  }, [live.data, queued]);
  return { withdrawals, error: live.error };
}

export interface RequisitionLineProgress extends RequisitionLine {
  index: number;
  issued: number;
  remaining: number;
}

export interface RequisitionProgress {
  requisition: Requisition;
  lines: RequisitionLineProgress[];
  /** Every line fully issued. */
  complete: boolean;
  withdrawals: Withdrawal[];
}

export function requisitionProgress(requisitions: Requisition[], withdrawals: Withdrawal[]): RequisitionProgress[] {
  const grouped = new Map<string, Withdrawal[]>();
  for (const w of withdrawals) grouped.set(w.entry.requisitionId, [...(grouped.get(w.entry.requisitionId) ?? []), w]);
  return requisitions.map((requisition) => {
    const list = grouped.get(requisition.id) ?? [];
    const lines = requisition.lines.map((line, index) => {
      const issued = roundQty(
        list.filter((w) => w.entry.lineIndex === index).reduce((sum, w) => sum + w.entry.issuedQty, 0),
      );
      return { ...line, index, issued, remaining: roundQty(Math.max(0, line.quantity - issued)) };
    });
    return { requisition, lines, complete: lines.every((l) => l.remaining <= 0), withdrawals: list };
  });
}

export function useRequisitionProgress(enabled = true) {
  const { requisitions, error } = useRequisitions(enabled);
  const { withdrawals, error: withdrawalsError } = useWithdrawals(enabled);
  const progress = useMemo(
    () => (requisitions && withdrawals ? requisitionProgress(requisitions, withdrawals) : null),
    [requisitions, withdrawals],
  );
  return { progress, requisitions, withdrawals, error: error ?? withdrawalsError };
}

export type ServeStatus = "open" | "in progress" | "closed" | "void";

/**
 * Where an RS/PO stands: open (nothing withdrawn yet), in progress (some withdrawn), closed
 * (fully served, or closed by a lead) or void.
 */
export function serveStatus(p: RequisitionProgress): ServeStatus {
  if (p.requisition.status === "cancelled") return "void";
  if (p.requisition.status === "closed" || p.complete) return "closed";
  return p.lines.some((l) => l.issued > 0) ? "in progress" : "open";
}

export const SERVE_TONE: Record<ServeStatus, "green" | "sky" | "slate" | "red"> = {
  open: "green",
  "in progress": "sky",
  closed: "slate",
  void: "red",
};
