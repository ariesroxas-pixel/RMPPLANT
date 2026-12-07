"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useMemo } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { Alert, Button, Spinner } from "@/components/ui";
import { invoiceBalances } from "@/lib/billing/billing";
import { useCompanySettings, useInvoices, usePayments, useSalesOrders } from "@/lib/billing/data";
import { useMasters } from "@/lib/ledger/data";
import { formatPeso, formatQty } from "@/lib/master/form";

export default function InvoicePrintPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <InvoiceView />
    </Suspense>
  );
}

function InvoiceView() {
  const { can } = useCurrentUser();
  const id = useSearchParams().get("id");
  const settings = useCompanySettings();
  const masters = useMasters();
  const { items: invoices } = useInvoices();
  const { items: payments } = usePayments();
  const { items: orders } = useSalesOrders();

  const invoice = invoices?.find((i) => i.id === id);
  const balance = useMemo(
    () => (invoice && payments ? invoiceBalances([invoice], payments)[0] : undefined),
    [invoice, payments],
  );

  if (!can("manageBilling")) return <Alert tone="error">You don&apos;t have access to invoices.</Alert>;
  if (!invoices || !settings || !masters.ready || !orders) return <Spinner />;
  if (!invoice) return <Alert tone="error">Invoice not found.</Alert>;

  const customer = masters.customers.get(invoice.customerCode);
  const totalQty = invoice.lines.reduce((s, l) => s + l.quantity, 0);
  const soNumber = (orderId: string) => orders.find((o) => o.id === orderId)?.soNumber ?? "";

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-4 flex gap-2 print:hidden">
        <Link href="/invoices/" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium">
          ← Invoices
        </Link>
        <Button onClick={() => window.print()}>Print</Button>
      </div>

      <article className="rounded-lg border border-slate-200 bg-white p-8 text-sm print:border-0 print:p-0">
        {invoice.status === "void" && (
          <p className="mb-4 rounded border-2 border-red-700 p-2 text-center text-lg font-bold tracking-widest text-red-700">
            VOID — {invoice.voidReason}
          </p>
        )}
        <header className="mb-6 flex flex-wrap items-start justify-between gap-4 border-b border-slate-300 pb-4">
          <div>
            <h1 className="text-xl font-bold">{settings.companyName || "Company name (set in Company settings)"}</h1>
            {settings.address && <p>{settings.address}</p>}
            <p className="text-slate-600">
              {[settings.tin && `TIN ${settings.tin}`, settings.phone, settings.email].filter(Boolean).join(" · ")}
            </p>
          </div>
          <div className="text-right">
            <p className="text-2xl font-bold tracking-wide">INVOICE</p>
            <p className="font-mono text-base">{invoice.invoiceNumber}</p>
          </div>
        </header>

        <section className="mb-6 grid gap-4 sm:grid-cols-2">
          <div>
            <h2 className="text-xs font-semibold text-slate-500 uppercase">Bill to</h2>
            <p className="font-medium">{invoice.customerName}</p>
            {customer?.address && <p>{customer.address}</p>}
            {customer?.tin && <p>TIN {customer.tin}</p>}
            {customer?.contactPerson && <p>Attn: {customer.contactPerson}</p>}
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 sm:justify-self-end">
            <dt className="text-slate-500">Invoice date</dt>
            <dd>{invoice.date}</dd>
            <dt className="text-slate-500">Terms</dt>
            <dd>{invoice.termsDays === 0 ? "Cash" : `${invoice.termsDays} days`}</dd>
            <dt className="text-slate-500">Due date</dt>
            <dd className="font-medium">{invoice.dueDate}</dd>
          </dl>
        </section>

        <table className="mb-4 w-full border-collapse text-xs">
          <thead>
            <tr className="border-y border-slate-400 text-left">
              <th className="py-1.5 pr-2">Date</th>
              <th className="py-1.5 pr-2">Q.DR#</th>
              <th className="py-1.5 pr-2">P.O. / S.O.</th>
              <th className="py-1.5 pr-2">Plate #</th>
              <th className="py-1.5 pr-2">Material</th>
              <th className="py-1.5 pr-2 text-right">Qty (cu.m)</th>
              <th className="py-1.5 pr-2 text-right">Unit price</th>
              <th className="py-1.5 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {invoice.lines.map((line) => (
              <tr key={line.haulId} className="border-b border-slate-200 break-inside-avoid">
                <td className="py-1 pr-2 whitespace-nowrap">{line.date}</td>
                <td className="py-1 pr-2 font-mono">{line.qdrNumber}</td>
                <td className="py-1 pr-2">
                  {[line.customerPo, soNumber(line.salesOrderId)].filter(Boolean).join(" · ")}
                </td>
                <td className="py-1 pr-2">{line.plateNumber}</td>
                <td className="py-1 pr-2">{masters.materials.get(line.materialCode)?.name ?? line.materialCode}</td>
                <td className="py-1 pr-2 text-right tabular-nums">{formatQty(line.quantity)}</td>
                <td className="py-1 pr-2 text-right tabular-nums">{formatPeso(line.unitPrice)}</td>
                <td className="py-1 text-right tabular-nums">{formatPeso(line.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <section className="mb-6 flex justify-end">
          <dl className="grid w-72 grid-cols-[1fr_auto] gap-x-6 gap-y-1">
            <dt>{invoice.lines.length} hauls</dt>
            <dd className="text-right tabular-nums">{formatQty(totalQty)} cu.m</dd>
            <dt>Subtotal</dt>
            <dd className="text-right tabular-nums">{formatPeso(invoice.subtotal)}</dd>
            {invoice.vatRate > 0 && (
              <>
                <dt>VAT {invoice.vatRate}%</dt>
                <dd className="text-right tabular-nums">{formatPeso(invoice.vatAmount)}</dd>
              </>
            )}
            <dt className="border-t border-slate-400 pt-1 font-bold">Total</dt>
            <dd className="border-t border-slate-400 pt-1 text-right font-bold tabular-nums">
              {formatPeso(invoice.total)}
            </dd>
            {balance && balance.paid > 0 && (
              <>
                <dt>Paid</dt>
                <dd className="text-right tabular-nums">{formatPeso(balance.paid)}</dd>
                <dt className="font-semibold">Balance due</dt>
                <dd className="text-right font-semibold tabular-nums">{formatPeso(balance.balance)}</dd>
              </>
            )}
          </dl>
        </section>

        {invoice.notes && <p className="mb-4">Notes: {invoice.notes}</p>}
        {settings.invoiceFooter && <p className="mb-6 text-slate-700">{settings.invoiceFooter}</p>}

        <footer className="grid grid-cols-2 gap-12 pt-8">
          <div>
            <div className="border-t border-slate-500 pt-1">Prepared by: {invoice.createdByName}</div>
          </div>
          <div>
            <div className="border-t border-slate-500 pt-1">Received by (signature over printed name / date)</div>
          </div>
        </footer>
      </article>
    </div>
  );
}
