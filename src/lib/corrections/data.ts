"use client";

import { useMemo } from "react";
import { notifyChanged, useLive } from "../data/live";
import { useAdjustmentRequests, type DocumentKind } from "../inventory/data";
import type { FieldEntry } from "../ledger/entries";
import { getSupabase, rpc } from "../supabase";

/**
 * Void and edit with Admin approval: an encoder asks, an Admin approves (never their own).
 * Approving a void reverses the entries; approving an edit reverses them and records the
 * corrected ones. A saved PO or RS/PO is changed or voided the same way.
 */

export type PendingCorrection = "void" | "edit";

export interface Corrections {
  /** Entries already voided (reversed). */
  voided: Set<string>;
  /** Entries / documents with a void or edit waiting for the Admin (those this user can see). */
  pending: Map<string, PendingCorrection>;
  ready: boolean;
}

async function loadVoided(): Promise<string[]> {
  const { data, error } = await getSupabase()
    .from("ledger")
    .select("reversed_entry_id")
    .eq("type", "reversal")
    .not("reversed_entry_id", "is", null)
    .limit(5000);
  if (error) throw error;
  return (data ?? []).map((r) => String(r.reversed_entry_id));
}

export function useCorrections(): Corrections {
  const live = useLive("voidedEntries", ["ledger"], loadVoided);
  const { requests } = useAdjustmentRequests();
  return useMemo(() => {
    const pending = new Map<string, PendingCorrection>();
    for (const r of requests ?? []) {
      if (r.status !== "pending") continue;
      const how: PendingCorrection = r.kind === "edit" || r.kind === "document-edit" ? "edit" : "void";
      for (const id of r.entryIds) pending.set(id, how);
      if (r.docId) pending.set(r.docId, how);
    }
    return { voided: new Set(live.data ?? []), pending, ready: live.data !== null };
  }, [live.data, requests]);
}

/** Server fields that aren't part of what the encoder typed. */
function plainEntry(entry: FieldEntry): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...entry };
  for (const key of [
    "id",
    "createdBy",
    "createdByName",
    "createdAt",
    "requestId",
    "reversedEntryId",
    "replacesEntryIds",
  ])
    delete rest[key];
  return rest;
}

async function submit(p: Record<string, unknown>) {
  await rpc("submit_adjustment_request", { p: { reason: "entry-error", ...p } });
  await notifyChanged("adjustment_requests");
}

export function requestVoid(entryIds: string[], summary: string, notes: string) {
  return submit({ kind: "void", entryIds, entrySummary: summary, notes, summary: `Requested void of ${summary}` });
}

export function requestEdit(entryIds: string[], entries: FieldEntry[], summary: string, notes: string) {
  return submit({
    kind: "edit",
    entryIds,
    entries: entries.map(plainEntry),
    entrySummary: summary,
    notes,
    summary: `Requested edit of ${summary}`,
  });
}

export function requestDocumentVoid(docKind: DocumentKind, docId: string, summary: string, notes: string) {
  return submit({
    kind: "document-void",
    docKind,
    docId,
    entrySummary: summary,
    notes,
    summary: `Requested void of ${summary}`,
  });
}

export function requestDocumentEdit(
  docKind: DocumentKind,
  docId: string,
  payload: Record<string, unknown>,
  summary: string,
  notes: string,
) {
  return submit({
    kind: "document-edit",
    docKind,
    docId,
    payload,
    entrySummary: summary,
    notes,
    summary: `Requested edit of ${summary}`,
  });
}
