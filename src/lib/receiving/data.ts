"use client";

import { useMemo } from "react";
import { camelRow } from "../data/convert";
import { notifyChanged, selectAll, useLive } from "../data/live";
import { useOutbox } from "../data/outbox";
import type { DeliveryEntry } from "../ledger/entries";
import { roundQty } from "../units";
import { getSupabase, rpc } from "../supabase";

/**
 * Receiving: purchase orders for raw materials (Boulders, RCA) and the deliveries received
 * against them. Every delivery names a PO; what's delivered is taken off the PO's balance.
 */

export type DocStatus = "open" | "closed" | "cancelled";

export const STATUS_TONE: Record<DocStatus, "green" | "slate" | "red"> = {
  open: "green",
  closed: "slate",
  cancelled: "red",
};

export interface PoLine {
  materialCode: string;
  quantity: number;
  /** Price per item (₱ per cu.m), when given. */
  unitPrice?: number;
}

export interface PurchaseOrder {
  id: string;
  poNumber: string;
  supplierCode: string;
  date: string;
  lines: PoLine[];
  status: DocStatus;
  notes: string;
  /** RS# the PO was raised for (reference only). */
  rsReference: string;
  createdByName: string;
  createdAt: string;
}

async function loadPurchaseOrders(): Promise<PurchaseOrder[]> {
  const rows = await selectAll<Record<string, unknown>>((from, to) =>
    getSupabase()
      .from("purchase_orders")
      .select("*")
      .order("date", { ascending: false })
      .order("po_number")
      .range(from, to),
  );
  return rows.map((row) => {
    const po = camelRow<PurchaseOrder>(row);
    return {
      ...po,
      rsReference: po.rsReference ?? "",
      lines: (po.lines ?? []).map((l) => ({
        ...l,
        quantity: Number(l.quantity),
        unitPrice: l.unitPrice === undefined || l.unitPrice === null ? undefined : Number(l.unitPrice),
      })),
    };
  });
}

/** All purchase orders, newest first (kept on this computer for offline receiving). */
export function usePurchaseOrders(enabled = true) {
  const live = useLive("purchaseOrders", ["purchase_orders"], loadPurchaseOrders, enabled);
  return { orders: live.data, error: live.error };
}

export interface NewPurchaseOrder {
  id?: string;
  poNumber: string;
  supplierCode: string;
  date: string;
  lines: PoLine[];
  notes: string;
  rsReference: string;
}

export async function savePurchaseOrder(po: NewPurchaseOrder): Promise<string> {
  const id = await rpc<string>("save_purchase_order", { p: po });
  await notifyChanged("purchase_orders");
  return id;
}

export async function setPurchaseOrderStatus(id: string, status: DocStatus): Promise<void> {
  await rpc("set_purchase_order_status", { p_id: id, p_status: status });
  await notifyChanged("purchase_orders");
}

export interface ReceivedDelivery {
  id: string;
  poId: string | null;
  entry: DeliveryEntry & { createdByName?: string };
  /** Still on this computer, waiting to sync. */
  pending: boolean;
}

async function loadDeliveries(): Promise<{ rows: ReceivedDelivery[]; reversed: string[] }> {
  const [rows, reversals] = await Promise.all([
    selectAll<Record<string, unknown>>((from, to) =>
      getSupabase()
        .from("ledger")
        .select("id, date, entry, po_id, created_by_name")
        .eq("type", "delivery")
        .order("date", { ascending: false })
        .order("id")
        .range(from, to),
    ),
    selectAll<{ reversed_entry_id: string }>((from, to) =>
      getSupabase()
        .from("ledger")
        .select("reversed_entry_id")
        .eq("type", "reversal")
        .eq("entry->>reversedType", "delivery")
        .order("id")
        .range(from, to),
    ),
  ]);
  return {
    rows: rows.map((r) => ({
      id: String(r.id),
      poId: (r.po_id as string | null) ?? null,
      entry: { ...(r.entry as DeliveryEntry), date: String(r.date), createdByName: String(r.created_by_name ?? "") },
      pending: false,
    })),
    reversed: reversals.map((r) => r.reversed_entry_id),
  };
}

/**
 * Every delivery (not reversed), plus this user's deliveries still waiting to sync, so a PO's
 * balance is right even while offline.
 */
export function useDeliveries(enabled = true) {
  const live = useLive("allDeliveries", ["ledger"], loadDeliveries, enabled);
  const queued = useOutbox();
  const deliveries = useMemo(() => {
    if (!live.data) return null;
    const reversed = new Set(live.data.reversed);
    const saved = live.data.rows.filter((d) => !reversed.has(d.id));
    const ids = new Set(saved.map((d) => d.id));
    const waiting = queued
      .filter((i) => i.status === "waiting" && i.entry.type === "delivery" && !ids.has(i.id))
      .map((i): ReceivedDelivery => ({ id: i.id, poId: null, entry: i.entry as DeliveryEntry, pending: true }));
    return [...waiting, ...saved];
  }, [live.data, queued]);
  return { deliveries, error: live.error };
}

export interface PoLineProgress extends PoLine {
  delivered: number;
  balance: number;
  /** 0–100+ */
  percent: number;
}

export interface PoProgress {
  order: PurchaseOrder;
  lines: PoLineProgress[];
  ordered: number;
  delivered: number;
  balance: number;
  deliveries: ReceivedDelivery[];
}

/** Ordered vs delivered vs balance per PO line. Deliveries match a PO by its id or PO#. */
export function poProgress(orders: PurchaseOrder[], deliveries: ReceivedDelivery[]): PoProgress[] {
  const byNumber = new Map(orders.map((o) => [o.poNumber, o.id]));
  const grouped = new Map<string, ReceivedDelivery[]>();
  for (const d of deliveries) {
    const poId = d.poId ?? (d.entry.poNumber ? byNumber.get(d.entry.poNumber) : undefined);
    if (!poId) continue;
    grouped.set(poId, [...(grouped.get(poId) ?? []), d]);
  }
  return orders.map((order) => {
    const list = grouped.get(order.id) ?? [];
    const lines = order.lines.map((line) => {
      const delivered = roundQty(
        list.filter((d) => d.entry.materialCode === line.materialCode).reduce((sum, d) => sum + d.entry.quantity, 0),
      );
      return {
        ...line,
        delivered,
        balance: roundQty(line.quantity - delivered),
        percent: line.quantity > 0 ? Math.round((delivered / line.quantity) * 100) : 0,
      };
    });
    const ordered = roundQty(lines.reduce((s, l) => s + l.quantity, 0));
    const delivered = roundQty(lines.reduce((s, l) => s + l.delivered, 0));
    return { order, lines, ordered, delivered, balance: roundQty(ordered - delivered), deliveries: list };
  });
}

/** Convenience: progress of every PO, memoised. */
export function usePoProgress(enabled = true) {
  const { orders, error } = usePurchaseOrders(enabled);
  const { deliveries, error: deliveriesError } = useDeliveries(enabled);
  const progress = useMemo(() => (orders && deliveries ? poProgress(orders, deliveries) : null), [orders, deliveries]);
  return { progress, orders, deliveries, error: error ?? deliveriesError };
}
