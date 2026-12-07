/**
 * Sales and billing calculations (docs/SCOPE.md §4). Pure functions: no database access.
 * Money is in pesos, rounded to centavos.
 */

export function money(value: number): number {
  return Math.round((value + Number.EPSILON * Math.sign(value)) * 100) / 100;
}

export function documentNumber(prefix: string, seq: number): string {
  return `${prefix}-${String(seq).padStart(6, "0")}`;
}

/** Due date = invoice date + credit terms (days). */
export function dueDate(date: string, termsDays: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + termsDays)).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

// ---------- sales orders ----------

export interface SalesOrderLine {
  materialCode: string;
  orderedQty: number;
  unitPrice: number;
}

export interface SalesOrder {
  id: string;
  soNumber: string;
  customerCode: string;
  customerPo: string;
  date: string;
  lines: SalesOrderLine[];
  status: "open" | "completed" | "cancelled";
  notes: string;
}

export interface HaulForBilling {
  id: string;
  date: string;
  qdrNumber: string;
  customerCode: string;
  customerPo: string;
  materialCode: string;
  quantity: number;
  plateNumber: string;
  salesOrderId?: string;
}

export interface LineProgress extends SalesOrderLine {
  hauledQty: number;
  remainingQty: number;
}

/** Quantity hauled against each line of a sales order (reversed hauls excluded by the caller). */
export function salesOrderProgress(order: SalesOrder, hauls: HaulForBilling[]): LineProgress[] {
  return order.lines.map((line) => {
    const hauledQty = money(
      hauls
        .filter((h) => h.salesOrderId === order.id && h.materialCode === line.materialCode)
        .reduce((sum, h) => sum + h.quantity, 0),
    );
    return { ...line, hauledQty, remainingQty: money(line.orderedQty - hauledQty) };
  });
}

export function orderFullyHauled(progress: LineProgress[]): boolean {
  return progress.every((line) => line.remainingQty <= 0);
}

// ---------- pricing ----------

export type PriceSource = "sales-order" | "customer" | "standard";

export const PRICE_SOURCE_LABELS: Record<PriceSource, string> = {
  "sales-order": "Sales order price",
  customer: "Customer price",
  standard: "Standard price",
};

/** Sales order price, else the customer's special price, else the material's selling price. */
export function priceFor(
  haul: HaulForBilling,
  context: {
    salesOrders: Map<string, SalesOrder>;
    customerPrices: Record<string, number>;
    standardPrices: Map<string, number>;
  },
): { unitPrice: number; source: PriceSource } {
  const order = haul.salesOrderId ? context.salesOrders.get(haul.salesOrderId) : undefined;
  const orderLine = order?.lines.find((l) => l.materialCode === haul.materialCode);
  if (orderLine) return { unitPrice: orderLine.unitPrice, source: "sales-order" };
  const special = context.customerPrices[haul.materialCode];
  if (special !== undefined) return { unitPrice: special, source: "customer" };
  return { unitPrice: context.standardPrices.get(haul.materialCode) ?? 0, source: "standard" };
}

// ---------- invoices ----------

export interface InvoiceLine {
  haulId: string;
  date: string;
  qdrNumber: string;
  customerPo: string;
  plateNumber: string;
  materialCode: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  salesOrderId: string;
}

export interface InvoiceTotals {
  subtotal: number;
  vatRate: number;
  vatAmount: number;
  total: number;
}

export function buildInvoiceLines(
  hauls: HaulForBilling[],
  context: Parameters<typeof priceFor>[1],
): (InvoiceLine & { source: PriceSource })[] {
  return [...hauls]
    .sort((a, b) => a.date.localeCompare(b.date) || a.qdrNumber.localeCompare(b.qdrNumber))
    .map((haul) => {
      const { unitPrice, source } = priceFor(haul, context);
      return {
        haulId: haul.id,
        date: haul.date,
        qdrNumber: haul.qdrNumber,
        customerPo: haul.customerPo,
        plateNumber: haul.plateNumber,
        materialCode: haul.materialCode,
        quantity: haul.quantity,
        unitPrice,
        amount: money(haul.quantity * unitPrice),
        salesOrderId: haul.salesOrderId ?? "",
        source,
      };
    });
}

/** Prices are VAT-exclusive; VAT is added when enabled in the company settings. */
export function invoiceTotals(lines: { amount: number }[], vatRate: number): InvoiceTotals {
  const subtotal = money(lines.reduce((sum, l) => sum + l.amount, 0));
  const vatAmount = money((subtotal * vatRate) / 100);
  return { subtotal, vatRate, vatAmount, total: money(subtotal + vatAmount) };
}

// ---------- receivables ----------

export interface InvoiceRecord {
  id: string;
  invoiceNumber: string;
  customerCode: string;
  date: string;
  dueDate: string;
  total: number;
  status: "issued" | "void";
}

export interface Allocation {
  invoiceId: string;
  invoiceNumber: string;
  amount: number;
}

export interface PaymentRecord {
  id: string;
  customerCode: string;
  date: string;
  amount: number;
  method: "cash" | "check" | "bank";
  reference: string;
  receiptNumber: string;
  allocations: Allocation[];
  unapplied: number;
  status: "posted" | "void";
}

export interface InvoiceBalance extends InvoiceRecord {
  paid: number;
  balance: number;
}

/** Paid and outstanding amount per issued invoice (void invoices and payments are ignored). */
export function invoiceBalances(invoices: InvoiceRecord[], payments: PaymentRecord[]): InvoiceBalance[] {
  const paid = new Map<string, number>();
  for (const payment of payments) {
    if (payment.status !== "posted") continue;
    for (const a of payment.allocations) paid.set(a.invoiceId, money((paid.get(a.invoiceId) ?? 0) + a.amount));
  }
  return invoices
    .filter((inv) => inv.status === "issued")
    .map((inv) => {
      const p = paid.get(inv.id) ?? 0;
      return { ...inv, paid: p, balance: money(inv.total - p) };
    });
}

/**
 * Applies a payment to open invoices, oldest due date first. Whatever is left over stays
 * on the payment as unapplied (an advance) and can be applied to future invoices.
 */
export function autoAllocate(amount: number, open: InvoiceBalance[]): { allocations: Allocation[]; unapplied: number } {
  let left = money(amount);
  const allocations: Allocation[] = [];
  for (const inv of [...open].sort(
    (a, b) => a.dueDate.localeCompare(b.dueDate) || a.invoiceNumber.localeCompare(b.invoiceNumber),
  )) {
    if (left <= 0) break;
    if (inv.balance <= 0) continue;
    const applied = money(Math.min(left, inv.balance));
    allocations.push({ invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, amount: applied });
    left = money(left - applied);
  }
  return { allocations, unapplied: left };
}

export const AGING_BUCKETS = ["current", "1-30", "31-60", "61-90", "over-90"] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];
export const AGING_LABELS: Record<AgingBucket, string> = {
  current: "Current",
  "1-30": "1–30 days",
  "31-60": "31–60 days",
  "61-90": "61–90 days",
  "over-90": "Over 90 days",
};

export function agingBucket(dueDate: string, asOf: string): AgingBucket {
  const overdue = daysBetween(dueDate, asOf);
  if (overdue <= 0) return "current";
  if (overdue <= 30) return "1-30";
  if (overdue <= 60) return "31-60";
  if (overdue <= 90) return "61-90";
  return "over-90";
}

export type AgingRow = Record<AgingBucket, number> & { customerCode: string; total: number; unapplied: number };

/** Outstanding balance per customer, by how long it is past due. */
export function agingReport(balances: InvoiceBalance[], payments: PaymentRecord[], asOf: string): AgingRow[] {
  const rows = new Map<string, AgingRow>();
  const row = (customerCode: string) => {
    let r = rows.get(customerCode);
    if (!r) {
      r = { customerCode, current: 0, "1-30": 0, "31-60": 0, "61-90": 0, "over-90": 0, total: 0, unapplied: 0 };
      rows.set(customerCode, r);
    }
    return r;
  };
  for (const inv of balances) {
    if (inv.balance <= 0 || inv.date > asOf) continue;
    const r = row(inv.customerCode);
    const bucket = agingBucket(inv.dueDate, asOf);
    r[bucket] = money(r[bucket] + inv.balance);
    r.total = money(r.total + inv.balance);
  }
  for (const p of payments) {
    if (p.status === "posted" && p.unapplied > 0 && p.date <= asOf) {
      const r = row(p.customerCode);
      r.unapplied = money(r.unapplied + p.unapplied);
    }
  }
  return [...rows.values()].sort((a, b) => b.total - a.total || a.customerCode.localeCompare(b.customerCode));
}

export interface StatementLine {
  date: string;
  kind: "invoice" | "payment";
  reference: string;
  description: string;
  debit: number;
  credit: number;
  balance: number;
}

export interface Statement {
  customerCode: string;
  from: string;
  to: string;
  opening: number;
  lines: StatementLine[];
  closing: number;
}

const METHOD_LABELS: Record<PaymentRecord["method"], string> = { cash: "Cash", check: "Check", bank: "Bank transfer" };

/** Statement of Account: invoices (debits) and payments (credits) with a running balance. */
export function statementOfAccount(
  customerCode: string,
  invoices: InvoiceRecord[],
  payments: PaymentRecord[],
  from: string,
  to: string,
): Statement {
  const mine = invoices.filter((i) => i.customerCode === customerCode && i.status === "issued");
  const paid = payments.filter((p) => p.customerCode === customerCode && p.status === "posted");
  const opening = money(
    mine.filter((i) => i.date < from).reduce((s, i) => s + i.total, 0) -
      paid.filter((p) => p.date < from).reduce((s, p) => s + p.amount, 0),
  );
  const events = [
    ...mine
      .filter((i) => i.date >= from && i.date <= to)
      .map((i) => ({
        date: i.date,
        kind: "invoice" as const,
        reference: i.invoiceNumber,
        description: `Invoice, due ${i.dueDate}`,
        debit: i.total,
        credit: 0,
      })),
    ...paid
      .filter((p) => p.date >= from && p.date <= to)
      .map((p) => ({
        date: p.date,
        kind: "payment" as const,
        reference: p.receiptNumber || p.reference || "Payment",
        description: `${METHOD_LABELS[p.method]}${p.reference ? ` ${p.reference}` : ""}`,
        debit: 0,
        credit: p.amount,
      })),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.kind === "invoice" ? -1 : 1));
  let balance = opening;
  const lines = events.map((e) => {
    balance = money(balance + e.debit - e.credit);
    return { ...e, balance };
  });
  return { customerCode, from, to, opening, lines, closing: balance };
}
