import { describe, expect, it } from "vitest";
import {
  agingBucket,
  agingReport,
  autoAllocate,
  buildInvoiceLines,
  documentNumber,
  dueDate,
  invoiceBalances,
  invoiceTotals,
  money,
  priceFor,
  salesOrderProgress,
  statementOfAccount,
  type HaulForBilling,
  type InvoiceRecord,
  type PaymentRecord,
  type SalesOrder,
} from "./billing";

const haul = (id: string, fields: Partial<HaulForBilling> = {}): HaulForBilling => ({
  id,
  date: "2026-12-01",
  qdrNumber: id,
  customerCode: "ACME",
  customerPo: "PO-1",
  materialCode: "G1",
  quantity: 12,
  plateNumber: "ABC 1",
  ...fields,
});

const order: SalesOrder = {
  id: "so1",
  soNumber: "SO-000001",
  customerCode: "ACME",
  customerPo: "PO-1",
  date: "2026-12-01",
  lines: [
    { materialCode: "G1", orderedQty: 30, unitPrice: 1100 },
    { materialCode: "S1", orderedQty: 10, unitPrice: 900 },
  ],
  status: "open",
  notes: "",
};

const context = {
  salesOrders: new Map([["so1", order]]),
  customerPrices: { G1: 1150 } as Record<string, number>,
  standardPrices: new Map([
    ["G1", 1200],
    ["S1", 950],
    ["BASECOURSE", 900],
  ]),
};

describe("helpers", () => {
  it("formats numbers and due dates", () => {
    expect(documentNumber("INV", 42)).toBe("INV-000042");
    expect(dueDate("2026-12-15", 30)).toBe("2027-01-14");
    expect(dueDate("2026-12-15", 0)).toBe("2026-12-15");
    expect(money(0.1 + 0.2)).toBe(0.3);
  });
});

describe("sales order progress", () => {
  it("adds up hauls linked to the order per material", () => {
    const progress = salesOrderProgress(order, [
      haul("h1", { salesOrderId: "so1" }),
      haul("h2", { salesOrderId: "so1", quantity: 12.6 }),
      haul("h3"),
      haul("h4", { salesOrderId: "so1", materialCode: "S1", quantity: 12 }),
    ]);
    expect(progress.map((p) => [p.materialCode, p.hauledQty, p.remainingQty])).toEqual([
      ["G1", 24.6, 5.4],
      ["S1", 12, -2],
    ]);
  });
});

describe("pricing", () => {
  it("uses the sales order price, then the customer price, then the standard price", () => {
    expect(priceFor(haul("a", { salesOrderId: "so1" }), context)).toEqual({ unitPrice: 1100, source: "sales-order" });
    expect(priceFor(haul("b"), context)).toEqual({ unitPrice: 1150, source: "customer" });
    expect(priceFor(haul("c", { materialCode: "BASECOURSE" }), context)).toEqual({
      unitPrice: 900,
      source: "standard",
    });
    // A linked order without that material falls back to the customer/standard price.
    expect(priceFor(haul("d", { salesOrderId: "so1", materialCode: "BASECOURSE" }), context).source).toBe("standard");
  });

  it("builds invoice lines in date order and totals with optional VAT", () => {
    const lines = buildInvoiceLines(
      [haul("h2", { date: "2026-12-03", quantity: 12.6 }), haul("h1", { salesOrderId: "so1" })],
      context,
    );
    expect(lines.map((l) => [l.haulId, l.unitPrice, l.amount])).toEqual([
      ["h1", 1100, 13200],
      ["h2", 1150, 14490],
    ]);
    expect(invoiceTotals(lines, 0)).toEqual({ subtotal: 27690, vatRate: 0, vatAmount: 0, total: 27690 });
    expect(invoiceTotals(lines, 12)).toEqual({ subtotal: 27690, vatRate: 12, vatAmount: 3322.8, total: 31012.8 });
  });
});

const invoice = (
  id: string,
  date: string,
  due: string,
  total: number,
  status: "issued" | "void" = "issued",
): InvoiceRecord => ({
  id,
  invoiceNumber: `INV-${id}`,
  customerCode: "ACME",
  date,
  dueDate: due,
  total,
  status,
});

const payment = (
  id: string,
  date: string,
  amount: number,
  allocations: PaymentRecord["allocations"],
  unapplied = 0,
): PaymentRecord => ({
  id,
  customerCode: "ACME",
  date,
  amount,
  method: "check",
  reference: `CHK ${id}`,
  receiptNumber: `AR-${id}`,
  allocations,
  unapplied,
  status: "posted",
});

describe("receivables", () => {
  const invoices = [
    invoice("1", "2026-09-01", "2026-10-01", 10000),
    invoice("2", "2026-11-01", "2026-12-01", 5000),
    invoice("3", "2026-12-01", "2026-12-31", 8000),
    invoice("4", "2026-12-02", "2027-01-01", 999, "void"),
  ];
  const payments = [payment("p1", "2026-10-15", 4000, [{ invoiceId: "1", invoiceNumber: "INV-1", amount: 4000 }])];

  it("computes balances, ignoring void invoices", () => {
    const balances = invoiceBalances(invoices, payments);
    expect(balances.map((b) => [b.id, b.paid, b.balance])).toEqual([
      ["1", 4000, 6000],
      ["2", 0, 5000],
      ["3", 0, 8000],
    ]);
  });

  it("applies a payment to the oldest due invoices first, keeping any excess as unapplied", () => {
    const balances = invoiceBalances(invoices, payments);
    expect(autoAllocate(7000, balances)).toEqual({
      allocations: [
        { invoiceId: "1", invoiceNumber: "INV-1", amount: 6000 },
        { invoiceId: "2", invoiceNumber: "INV-2", amount: 1000 },
      ],
      unapplied: 0,
    });
    expect(autoAllocate(20000, balances).unapplied).toBe(1000);
  });

  it("ages balances by days past due", () => {
    expect(agingBucket("2026-12-31", "2026-12-03")).toBe("current");
    expect(agingBucket("2026-12-01", "2026-12-03")).toBe("1-30");
    expect(agingBucket("2026-10-01", "2026-12-03")).toBe("61-90");
    expect(agingBucket("2026-08-01", "2026-12-03")).toBe("over-90");
    const report = agingReport(
      invoiceBalances(invoices, payments),
      [payment("p2", "2026-12-02", 500, [], 500)],
      "2026-12-03",
    );
    expect(report).toEqual([
      {
        customerCode: "ACME",
        current: 8000,
        "1-30": 5000,
        "31-60": 0,
        "61-90": 6000,
        "over-90": 0,
        total: 19000,
        unapplied: 500,
      },
    ]);
  });

  it("keeps same-day items in the order given", () => {
    const sameDay = [payment("first", "2026-12-03", 100, []), payment("second", "2026-12-03", 50, [])];
    const statement = statementOfAccount("ACME", [], sameDay, "2026-12-01", "2026-12-31");
    expect(statement.lines.map((l) => l.reference)).toEqual(["AR-first", "AR-second"]);
  });

  it("builds a statement of account with an opening and running balance", () => {
    const statement = statementOfAccount("ACME", invoices, payments, "2026-10-01", "2026-12-31");
    expect(statement.opening).toBe(10000);
    expect(statement.lines.map((l) => [l.date, l.reference, l.debit, l.credit, l.balance])).toEqual([
      ["2026-10-15", "AR-p1", 0, 4000, 6000],
      ["2026-11-01", "INV-2", 5000, 0, 11000],
      ["2026-12-01", "INV-3", 8000, 0, 19000],
    ]);
    expect(statement.closing).toBe(19000);
  });
});
