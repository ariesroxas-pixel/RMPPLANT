"use client";

import { useCallback, useMemo } from "react";
import type { AuditActor } from "../audit";
import { camelRow, snakeRow } from "../data/convert";
import { notifyChanged, selectAll, useLive } from "../data/live";
import { getSupabase, rpc } from "../supabase";
import {
  type Allocation,
  type HaulForBilling,
  type InvoiceLine,
  type InvoiceRecord,
  type InvoiceTotals,
  type PaymentRecord,
  type SalesOrder,
  type SalesOrderLine,
} from "./billing";

// ---------- company settings ----------

export interface CompanySettings {
  companyName: string;
  address: string;
  tin: string;
  phone: string;
  email: string;
  siteLocation: string;
  vatEnabled: boolean;
  vatRate: number;
  invoiceFooter: string;
}

export const DEFAULT_SETTINGS: CompanySettings = {
  companyName: "",
  address: "",
  tin: "",
  phone: "",
  email: "",
  siteLocation: "",
  vatEnabled: false,
  vatRate: 12,
  invoiceFooter: "",
};

async function loadCompanySettings(): Promise<CompanySettings> {
  const { data, error } = await getSupabase().from("company_settings").select("*").maybeSingle();
  if (error) throw error;
  if (!data) return DEFAULT_SETTINGS;
  const row = camelRow<Record<string, unknown>>(data);
  const settings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof CompanySettings)[]) {
    if (row[key] !== undefined && row[key] !== null) (settings as Record<string, unknown>)[key] = row[key];
  }
  settings.vatRate = Number(settings.vatRate);
  return settings;
}

export function useCompanySettings(): CompanySettings | null {
  const live = useLive("companySettings", ["company_settings"], loadCompanySettings);
  if (live.data === null && live.error) return DEFAULT_SETTINGS;
  return live.data;
}

export async function saveCompanySettings(_actor: AuditActor, settings: CompanySettings, _before: CompanySettings) {
  await rpc("save_company_settings", { p: snakeRow(settings) });
  await notifyChanged("company_settings");
}

// ---------- lists ----------

function useTable<T>(table: string, sortColumn: string, map: (row: Record<string, unknown>) => T, enabled = true) {
  const load = useCallback(async () => {
    const rows = await selectAll<Record<string, unknown>>((from, to) =>
      getSupabase()
        .from(table)
        .select("*")
        .order(sortColumn, { ascending: false })
        .order("created_at", { ascending: false })
        .order("id")
        .range(from, to),
    );
    return rows.map(map);
    // `map` is a stable module-level function at every call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table, sortColumn]);
  const live = useLive(`table:${table}`, [table], load, enabled);
  return { items: live.data, error: live.error };
}

export interface StoredSalesOrder extends SalesOrder {
  seq: number;
  createdByName: string;
}

const toOrder = (row: Record<string, unknown>) => camelRow<StoredSalesOrder>(row);
export const useSalesOrders = () => useTable("sales_orders", "seq", toOrder);

export interface StoredInvoice extends InvoiceRecord {
  seq: number;
  customerName: string;
  termsDays: number;
  lines: InvoiceLine[];
  subtotal: number;
  vatRate: number;
  vatAmount: number;
  notes: string;
  createdByName: string;
  createdAt: string | null;
  voidedByName: string | null;
  voidReason: string;
}

const toInvoice = (row: Record<string, unknown>) => camelRow<StoredInvoice>(row);
export const useInvoices = (enabled = true) => useTable("invoices", "seq", toInvoice, enabled);

export interface StoredPayment extends PaymentRecord {
  customerName: string;
  createdAt: string | null;
  checkDate: string | null;
  notes: string;
  createdByName: string;
  voidedByName: string | null;
  voidReason: string;
}

const toPayment = (row: Record<string, unknown>) => camelRow<StoredPayment>(row);
export const usePayments = (enabled = true) => useTable("payments", "date", toPayment, enabled);

// ---------- hauls ----------

function toHaul(row: Record<string, unknown>): HaulForBilling {
  const data = row.entry as Record<string, unknown>;
  return {
    id: String(row.id),
    date: String(row.date),
    qdrNumber: String(data.qdrNumber),
    customerCode: String(data.customerCode),
    customerPo: String(data.customerPo ?? ""),
    materialCode: String(data.materialCode),
    quantity: Number(data.quantity),
    plateNumber: String(data.plateNumber ?? ""),
    salesOrderId: data.salesOrderId ? String(data.salesOrderId) : undefined,
  };
}

/** Ids of entries that have been reversed. */
async function reversedIds(ids: string[]): Promise<Set<string>> {
  const result = new Set<string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await getSupabase()
      .from("ledger")
      .select("reversed_entry_id")
      .in("reversed_entry_id", ids.slice(i, i + 200));
    if (error) throw error;
    for (const r of data ?? []) result.add(String(r.reversed_entry_id));
  }
  return result;
}

/** A customer's hauls that are synced, not reversed and not on a (non-void) invoice yet. */
export async function loadUninvoicedHauls(customerCode: string): Promise<HaulForBilling[]> {
  const [hauls, invoiced] = await Promise.all([
    selectAll<Record<string, unknown>>((from, to) =>
      getSupabase()
        .from("ledger")
        .select("id, date, entry, created_at")
        .eq("type", "hauling")
        .eq("customer_code", customerCode)
        .order("date")
        .order("created_at")
        .order("id")
        .range(from, to),
    ),
    selectAll<{ haul_id: string }>((from, to) =>
      getSupabase()
        .from("invoiced_hauls")
        .select("haul_id")
        .eq("customer_code", customerCode)
        .order("haul_id")
        .range(from, to),
    ),
  ]);
  const taken = new Set(invoiced.map((r) => r.haul_id));
  const open = hauls.filter((h) => !taken.has(String(h.id)));
  const reversed = await reversedIds(open.map((h) => String(h.id)));
  return open.filter((h) => !reversed.has(String(h.id))).map(toHaul);
}

async function loadOrderHauls(ids: string[]): Promise<HaulForBilling[]> {
  if (ids.length === 0) return [];
  const hauls: Record<string, unknown>[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    hauls.push(
      ...(await selectAll<Record<string, unknown>>((from, to) =>
        getSupabase()
          .from("ledger")
          .select("id, date, entry")
          .in("sales_order_id", ids.slice(i, i + 200))
          .order("id")
          .range(from, to),
      )),
    );
  }
  const reversed = await reversedIds(hauls.map((h) => String(h.id)));
  return hauls.filter((h) => !reversed.has(String(h.id))).map(toHaul);
}

/** Hauls linked to sales orders (for ordered vs hauled), reversed hauls excluded. */
export function useOrderHauls(orderIds: string[]): HaulForBilling[] | null {
  const key = [...orderIds].sort().join(",");
  const load = useCallback(() => loadOrderHauls(key ? key.split(",") : []), [key]);
  const live = useLive(`orderHauls:${key.length > 200 ? hashKey(key) : key}`, ["ledger"], load);
  return useMemo(() => live.data, [live.data]);
}

function hashKey(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  return `${text.length}-${h}`;
}

// ---------- numbered documents (numbers come from the database) ----------

export async function createSalesOrder(
  _actor: AuditActor,
  order: { customerCode: string; customerPo: string; date: string; lines: SalesOrderLine[]; notes: string },
) {
  const result = await rpc<{ id: string; number: string }>("create_sales_order", { p: order });
  await notifyChanged("sales_orders");
  return result;
}

export async function setSalesOrderStatus(_actor: AuditActor, order: StoredSalesOrder, status: SalesOrder["status"]) {
  await rpc("set_sales_order_status", { p_id: order.id, p_status: status });
  await notifyChanged("sales_orders");
}

export async function createInvoice(
  actor: AuditActor,
  invoice: {
    customerCode: string;
    customerName: string;
    date: string;
    dueDate: string;
    termsDays: number;
    lines: InvoiceLine[];
    totals: InvoiceTotals;
    notes: string;
  },
) {
  const { totals, customerName, dueDate, ...rest } = invoice;
  void customerName; // the database copies the customer's name and computes the due date
  void dueDate;
  const result = await rpc<{ id: string; number: string }>("create_invoice", {
    p: { ...rest, subtotal: totals.subtotal, vatRate: totals.vatRate, total: totals.total },
  });
  await notifyChanged("invoices", "invoiced_hauls");
  return result;
}

export async function voidInvoice(_actor: AuditActor, invoice: StoredInvoice, reason: string) {
  await rpc("void_invoice", { p_id: invoice.id, p_reason: reason });
  await notifyChanged("invoices", "invoiced_hauls");
}

export async function recordPayment(
  actor: AuditActor,
  payment: {
    customerCode: string;
    customerName: string;
    date: string;
    method: PaymentRecord["method"];
    reference: string;
    checkDate: string | null;
    receiptNumber: string;
    amount: number;
    allocations: Allocation[];
    unapplied: number;
    notes: string;
  },
) {
  const { customerName, unapplied, ...rest } = payment;
  void customerName; // the database copies the name and computes the unapplied amount
  void unapplied;
  await rpc("record_payment", { p: rest });
  await notifyChanged("payments");
}

export async function voidPayment(_actor: AuditActor, payment: StoredPayment, reason: string) {
  await rpc("void_payment", { p_id: payment.id, p_reason: reason });
  await notifyChanged("payments");
}

/** Applies (part of) a payment's unapplied amount to more invoices. Existing allocations are kept. */
export async function applyAdvance(_actor: AuditActor, payment: StoredPayment, added: Allocation[]) {
  const total = Math.round(added.reduce((sum, a) => sum + a.amount, 0) * 100) / 100;
  const unapplied = Math.round((payment.unapplied - total) * 100) / 100;
  if (total <= 0 || unapplied < 0)
    throw new Error("Apply an amount greater than 0 and no more than the unapplied balance.");
  await rpc("apply_advance", { p_payment_id: payment.id, p_added: added });
  await notifyChanged("payments");
}
