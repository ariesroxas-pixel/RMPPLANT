"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { FormErrors } from "@/components/master/PartyForm";
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  PageHeader,
  SelectField,
  Spinner,
  TextField,
} from "@/components/ui";
import {
  PRICE_SOURCE_LABELS,
  buildInvoiceLines,
  dueDate,
  invoiceBalances,
  invoiceTotals,
  type HaulForBilling,
} from "@/lib/billing/billing";
import {
  createInvoice,
  loadUninvoicedHauls,
  useCompanySettings,
  useInvoices,
  usePayments,
  useSalesOrders,
  voidInvoice,
  type StoredInvoice,
} from "@/lib/billing/data";
import { friendlyError } from "@/lib/format";
import { activeOnly, todayInManila, useMasters } from "@/lib/ledger/data";
import { formatPeso, formatQty, toNumber } from "@/lib/master/form";
import { useOnline } from "@/lib/useOnline";

export default function InvoicesPage() {
  const { can, actor } = useCurrentUser();
  const online = useOnline();
  const masters = useMasters();
  const settings = useCompanySettings();
  const { items: invoices, error: invoicesError } = useInvoices();
  const { items: payments } = usePayments();
  const { items: orders } = useSalesOrders();
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [draftKey, setDraftKey] = useState(0);
  const [voiding, setVoiding] = useState<StoredInvoice | null>(null);

  const balances = useMemo(
    () => new Map(invoiceBalances(invoices ?? [], payments ?? []).map((b) => [b.id, b])),
    [invoices, payments],
  );
  const paymentsOn = (invoiceId: string) =>
    (payments ?? []).some((p) => p.status === "posted" && p.allocations.some((a) => a.invoiceId === invoiceId));

  if (!can("manageBilling")) return <Alert tone="error">You don&apos;t have access to invoices.</Alert>;

  return (
    <>
      <PageHeader
        title="Invoices"
        description="Bill customers for their hauls. Each haul (Q.DR#) can be on only one invoice."
      />
      <div className="space-y-6">
        {!online && <Alert tone="warning">Invoicing needs an internet connection.</Alert>}
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {invoicesError && <Alert tone="error">{invoicesError}</Alert>}

        {masters.ready && settings && orders ? (
          <NewInvoice
            key={draftKey}
            disabled={!online}
            vatRate={settings.vatEnabled ? settings.vatRate : 0}
            onIssue={async (draft) => {
              setMessage(null);
              try {
                const { number } = await createInvoice(actor, draft);
                setDraftKey((k) => k + 1); // start a fresh draft
                setMessage({ tone: "success", text: `Issued ${number}.` });
              } catch (err) {
                setMessage({
                  tone: "error",
                  text: `${friendlyError(err)} If someone else just invoiced the same hauls, choose the customer again.`,
                });
              }
            }}
            context={{
              customers: masters.customers,
              orders: new Map(orders.map((o) => [o.id, o])),
              standardPrices: new Map([...masters.materials].map(([code, m]) => [code, m.sellingPrice])),
              materialName: (code) => masters.materials.get(code)?.name ?? code,
            }}
          />
        ) : (
          <Spinner />
        )}

        <Card title="Invoices">
          {!invoices || !payments ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Invoices"
              rows={invoices}
              rowKey={(i) => i.id}
              empty="No invoices yet."
              columns={[
                {
                  header: "Invoice",
                  className: "whitespace-nowrap",
                  cell: (i) => (
                    <>
                      <div className="font-mono font-medium">{i.invoiceNumber}</div>
                      <div className="text-xs text-slate-500">{i.date}</div>
                    </>
                  ),
                },
                { header: "Customer", cell: (i) => i.customerName },
                { header: "Hauls", numeric: true, cell: (i) => i.lines.length },
                { header: "Total", numeric: true, cell: (i) => formatPeso(i.total) },
                {
                  header: "Paid",
                  numeric: true,
                  cell: (i) => (i.status === "void" ? "—" : formatPeso(balances.get(i.id)?.paid)),
                },
                {
                  header: "Balance",
                  numeric: true,
                  cell: (i) =>
                    i.status === "void" ? (
                      "—"
                    ) : (
                      <span className="font-semibold">{formatPeso(balances.get(i.id)?.balance)}</span>
                    ),
                },
                {
                  header: "Due",
                  className: "whitespace-nowrap",
                  cell: (i) => {
                    if (i.status === "void") return <Badge tone="slate">Void</Badge>;
                    const balance = balances.get(i.id)?.balance ?? 0;
                    if (balance <= 0) return <Badge tone="green">Paid</Badge>;
                    const overdue = i.dueDate < todayInManila();
                    return (
                      <>
                        <div>{i.dueDate}</div>
                        {overdue && <Badge tone="red">Overdue</Badge>}
                      </>
                    );
                  },
                },
                {
                  header: "",
                  className: "whitespace-nowrap text-right",
                  cell: (i) => (
                    <span className="inline-flex items-center gap-2">
                      <Link href={`/invoices/print/?id=${i.id}`} className="text-sm font-medium text-sky-700 underline">
                        View / print
                      </Link>
                      {i.status === "issued" && can("approveAdjustments") && (
                        <Button
                          variant="ghost"
                          disabled={!online || paymentsOn(i.id)}
                          title={paymentsOn(i.id) ? "Void the payments on this invoice first" : undefined}
                          onClick={() => setVoiding(i)}
                        >
                          Void
                        </Button>
                      )}
                    </span>
                  ),
                },
              ]}
            />
          )}
        </Card>
      </div>

      <Dialog
        open={voiding !== null}
        title={voiding ? `Void ${voiding.invoiceNumber}` : ""}
        onClose={() => setVoiding(null)}
      >
        {voiding && (
          <VoidForm
            onCancel={() => setVoiding(null)}
            onConfirm={async (reason) => {
              const invoice = voiding;
              setVoiding(null);
              try {
                await voidInvoice(actor, invoice, reason);
                setMessage({
                  tone: "success",
                  text: `${invoice.invoiceNumber} voided. Its hauls can be invoiced again.`,
                });
              } catch (err) {
                setMessage({ tone: "error", text: friendlyError(err) });
              }
            }}
          />
        )}
      </Dialog>
    </>
  );
}

interface Context {
  customers: ReturnType<typeof useMasters>["customers"];
  orders: Map<string, import("@/lib/billing/billing").SalesOrder>;
  standardPrices: Map<string, number>;
  materialName: (code: string) => string;
}

function NewInvoice({
  context,
  vatRate,
  disabled,
  onIssue,
}: {
  context: Context;
  vatRate: number;
  disabled: boolean;
  onIssue: (draft: Parameters<typeof createInvoice>[1]) => Promise<void>;
}) {
  const customers = activeOnly(context.customers);
  const today = todayInManila();
  const [customerCode, setCustomerCode] = useState("");
  const [hauls, setHauls] = useState<HaulForBilling[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [date, setDate] = useState(today);
  const [terms, setTerms] = useState("");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [issuing, setIssuing] = useState(false);

  const customer = context.customers.get(customerCode);

  useEffect(() => {
    if (!customerCode) return;
    let cancelled = false;
    loadUninvoicedHauls(customerCode)
      .then((list) => !cancelled && setHauls(list))
      .catch((err) => !cancelled && setLoadError(friendlyError(err)));
    return () => {
      cancelled = true;
    };
  }, [customerCode]);

  const lines = useMemo(
    () =>
      buildInvoiceLines(
        (hauls ?? []).filter((h) => !excluded.has(h.id)),
        {
          salesOrders: context.orders,
          customerPrices: customer?.prices ?? {},
          standardPrices: context.standardPrices,
        },
      ),
    [hauls, excluded, context, customer],
  );
  const allLines = useMemo(
    () =>
      buildInvoiceLines(hauls ?? [], {
        salesOrders: context.orders,
        customerPrices: customer?.prices ?? {},
        standardPrices: context.standardPrices,
      }),
    [hauls, context, customer],
  );
  const totals = invoiceTotals(lines, vatRate);
  const termsDays = terms.trim() === "" ? (customer?.creditTermsDays ?? 0) : toNumber(terms);

  async function issue() {
    const problems: string[] = [];
    if (!customer) problems.push("Choose a customer.");
    if (lines.length === 0) problems.push("Select at least one haul.");
    if (lines.length > 300) problems.push("At most 300 hauls per invoice; split it by date.");
    if (!Number.isInteger(termsDays) || termsDays < 0) problems.push("Terms must be whole days.");
    if (date > today) problems.push("The invoice date can't be in the future.");
    if (lines.some((l) => l.date > date)) problems.push("Some hauls are dated after the invoice date.");
    if (lines.some((l) => l.unitPrice <= 0))
      problems.push("Some hauls have no price. Set the selling price or a customer price first.");
    if (problems.length > 0 || !customer) {
      setErrors(problems);
      return;
    }
    setErrors([]);
    setIssuing(true);
    await onIssue({
      customerCode: customer.code,
      customerName: customer.name,
      date,
      dueDate: dueDate(date, termsDays),
      termsDays,
      lines: lines.map(({ source, ...line }) => {
        void source;
        return line;
      }),
      totals,
      notes: notes.trim(),
    });
    setIssuing(false);
  }

  return (
    <Card title="New invoice">
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <SelectField
            label="Customer"
            value={customerCode}
            onChange={(e) => {
              setCustomerCode(e.target.value);
              setHauls(null);
              setLoadError(null);
              setExcluded(new Set());
              setTerms("");
            }}
          >
            <option value="">Choose…</option>
            {customers.map(([code, c]) => (
              <option key={code} value={code}>
                {c.name}
              </option>
            ))}
          </SelectField>
          <TextField
            label="Invoice date"
            type="date"
            max={today}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <TextField
            label="Terms (days)"
            inputMode="numeric"
            value={terms}
            placeholder={customer ? String(customer.creditTermsDays) : ""}
            onChange={(e) => setTerms(e.target.value)}
            hint={
              customer
                ? `Due ${Number.isInteger(termsDays) && termsDays >= 0 ? dueDate(date, termsDays) : "—"}`
                : undefined
            }
          />
          <TextField label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        <FormErrors errors={errors} />
        {loadError && <Alert tone="error">{loadError}</Alert>}
        {customerCode && !hauls && !loadError && <Spinner label="Loading uninvoiced hauls…" />}
        {hauls && (
          <>
            <DataTable
              caption="Uninvoiced hauls"
              rows={allLines}
              rowKey={(l) => l.haulId}
              empty="This customer has no uninvoiced hauls."
              columns={[
                {
                  header: "",
                  cell: (l) => (
                    <Checkbox
                      label=""
                      aria-label={`Include Q.DR# ${l.qdrNumber}`}
                      checked={!excluded.has(l.haulId)}
                      onChange={(e) =>
                        setExcluded((set) => {
                          const next = new Set(set);
                          if (e.target.checked) next.delete(l.haulId);
                          else next.add(l.haulId);
                          return next;
                        })
                      }
                    />
                  ),
                },
                { header: "Date", cell: (l) => l.date, className: "whitespace-nowrap" },
                { header: "Q.DR#", cell: (l) => <span className="font-mono">{l.qdrNumber}</span> },
                {
                  header: "P.O. / order",
                  cell: (l) =>
                    [l.customerPo, context.orders.get(l.salesOrderId)?.soNumber].filter(Boolean).join(" · ") || "—",
                },
                { header: "Material", cell: (l) => context.materialName(l.materialCode) },
                { header: "Qty (cu.m)", numeric: true, cell: (l) => formatQty(l.quantity) },
                {
                  header: "Price",
                  numeric: true,
                  cell: (l) => (
                    <>
                      <div>{formatPeso(l.unitPrice)}</div>
                      <div className="text-xs text-slate-500">{PRICE_SOURCE_LABELS[l.source]}</div>
                    </>
                  ),
                },
                { header: "Amount", numeric: true, cell: (l) => formatPeso(l.amount) },
              ]}
            />
            {allLines.length > 0 && (
              <div className="flex flex-wrap items-end justify-between gap-4">
                <dl className="grid grid-cols-[auto_auto] gap-x-6 gap-y-1 text-sm">
                  <dt>Hauls</dt>
                  <dd className="text-right tabular-nums">
                    {lines.length} · {formatQty(lines.reduce((s, l) => s + l.quantity, 0))} cu.m
                  </dd>
                  <dt>Subtotal</dt>
                  <dd className="text-right tabular-nums">{formatPeso(totals.subtotal)}</dd>
                  {vatRate > 0 && (
                    <>
                      <dt>VAT {vatRate}%</dt>
                      <dd className="text-right tabular-nums">{formatPeso(totals.vatAmount)}</dd>
                    </>
                  )}
                  <dt className="font-semibold">Total</dt>
                  <dd className="text-right font-semibold tabular-nums">{formatPeso(totals.total)}</dd>
                </dl>
                <Button onClick={() => void issue()} disabled={disabled || issuing || lines.length === 0}>
                  {issuing ? "Issuing…" : `Issue invoice (${lines.length} hauls)`}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

function VoidForm({ onConfirm, onCancel }: { onConfirm: (reason: string) => void; onCancel: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <div className="space-y-4">
      <Alert tone="warning">
        A void invoice stays on record with its number. Its hauls become uninvoiced and can be billed on a new invoice.
      </Alert>
      <TextField label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} required />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="danger" disabled={reason.trim() === ""} onClick={() => onConfirm(reason.trim())}>
          Void invoice
        </Button>
      </div>
    </div>
  );
}
