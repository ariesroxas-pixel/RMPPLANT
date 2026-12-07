"use client";

import { useMemo, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { FormErrors } from "@/components/master/PartyForm";
import { Alert, Badge, Button, Card, Dialog, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { autoAllocate, invoiceBalances, money, type InvoiceBalance, type PaymentRecord } from "@/lib/billing/billing";
import {
  applyAdvance,
  recordPayment,
  useInvoices,
  usePayments,
  voidPayment,
  type StoredPayment,
} from "@/lib/billing/data";
import { friendlyError } from "@/lib/format";
import { activeOnly, todayInManila, useMasters } from "@/lib/ledger/data";
import { formatPeso, numberText, toNumber } from "@/lib/master/form";
import { useOnline } from "@/lib/useOnline";

const METHODS: { value: PaymentRecord["method"]; label: string }[] = [
  { value: "check", label: "Check" },
  { value: "bank", label: "Bank transfer / deposit" },
  { value: "cash", label: "Cash" },
];

export default function PaymentsPage() {
  const { can, actor } = useCurrentUser();
  const online = useOnline();
  const masters = useMasters();
  const { items: invoices } = useInvoices();
  const { items: payments, error } = usePayments();
  const [formKey, setFormKey] = useState(0);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [voiding, setVoiding] = useState<StoredPayment | null>(null);
  const [applying, setApplying] = useState<StoredPayment | null>(null);

  const balances = useMemo(() => invoiceBalances(invoices ?? [], payments ?? []), [invoices, payments]);

  if (!can("manageBilling")) return <Alert tone="error">You don&apos;t have access to payments.</Alert>;

  return (
    <>
      <PageHeader title="Payments" description="Record collections and apply them to the customer's invoices." />
      <div className="space-y-6">
        {!online && <Alert tone="warning">Recording payments needs an internet connection.</Alert>}
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {error && <Alert tone="error">{error}</Alert>}

        {!masters.ready || !invoices || !payments ? (
          <Spinner />
        ) : (
          <PaymentForm
            key={formKey}
            customers={activeOnly(masters.customers).map(([code, c]) => ({ code, name: c.name }))}
            balances={balances}
            disabled={!online}
            onSave={async (payment) => {
              setMessage(null);
              try {
                await recordPayment(actor, payment);
                setFormKey((k) => k + 1); // start a fresh form
                setMessage({
                  tone: "success",
                  text: `Recorded ${formatPeso(payment.amount)} from ${payment.customerName}.`,
                });
              } catch (err) {
                setMessage({ tone: "error", text: friendlyError(err) });
              }
            }}
          />
        )}

        <Card title="Payments received">
          {!payments ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Payments"
              rows={payments}
              rowKey={(p) => p.id}
              empty="No payments yet."
              columns={[
                { header: "Date", cell: (p) => p.date, className: "whitespace-nowrap" },
                { header: "Customer", cell: (p) => p.customerName },
                {
                  header: "Method / reference",
                  cell: (p) => (
                    <>
                      <div>
                        {METHODS.find((m) => m.value === p.method)?.label} {p.reference}
                      </div>
                      {p.checkDate && <div className="text-xs text-slate-500">Check dated {p.checkDate}</div>}
                    </>
                  ),
                },
                { header: "Receipt #", cell: (p) => p.receiptNumber || "—" },
                { header: "Amount", numeric: true, cell: (p) => formatPeso(p.amount) },
                {
                  header: "Applied to",
                  cell: (p) =>
                    [
                      ...p.allocations.map((a) => `${a.invoiceNumber} ${formatPeso(a.amount)}`),
                      ...(p.unapplied > 0 ? [`Unapplied ${formatPeso(p.unapplied)}`] : []),
                    ].join(" · "),
                },
                {
                  header: "",
                  className: "whitespace-nowrap text-right",
                  cell: (p) =>
                    p.status === "void" ? (
                      <Badge tone="slate">Void</Badge>
                    ) : (
                      <span className="inline-flex gap-2">
                        {p.unapplied > 0 && (
                          <Button variant="secondary" disabled={!online} onClick={() => setApplying(p)}>
                            Apply advance
                          </Button>
                        )}
                        {can("approveAdjustments") && (
                          <Button variant="ghost" disabled={!online} onClick={() => setVoiding(p)}>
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

      <Dialog open={applying !== null} title="Apply advance to invoices" onClose={() => setApplying(null)}>
        {applying && (
          <ApplyAdvanceForm
            payment={applying}
            open={balances.filter((b) => b.customerCode === applying.customerCode && b.balance > 0)}
            onCancel={() => setApplying(null)}
            onConfirm={async (added) => {
              const payment = applying;
              setApplying(null);
              try {
                await applyAdvance(actor, payment, added);
                setMessage({
                  tone: "success",
                  text: `Applied ${formatPeso(added.reduce((s, a) => s + a.amount, 0))} of the advance.`,
                });
              } catch (err) {
                setMessage({ tone: "error", text: friendlyError(err) });
              }
            }}
          />
        )}
      </Dialog>

      <Dialog open={voiding !== null} title="Void payment" onClose={() => setVoiding(null)}>
        {voiding && (
          <VoidPaymentForm
            payment={voiding}
            onCancel={() => setVoiding(null)}
            onConfirm={async (reason) => {
              const payment = voiding;
              setVoiding(null);
              try {
                await voidPayment(actor, payment, reason);
                setMessage({ tone: "success", text: "Payment voided; its invoices are open again." });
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

function PaymentForm({
  customers,
  balances,
  disabled,
  onSave,
}: {
  customers: { code: string; name: string }[];
  balances: InvoiceBalance[];
  disabled: boolean;
  onSave: (payment: Parameters<typeof recordPayment>[1]) => Promise<void>;
}) {
  const today = todayInManila();
  const [customerCode, setCustomerCode] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [method, setMethod] = useState<PaymentRecord["method"]>("check");
  const [reference, setReference] = useState("");
  const [checkDate, setCheckDate] = useState("");
  const [receiptNumber, setReceiptNumber] = useState("");
  const [notes, setNotes] = useState("");
  const [applied, setApplied] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const open = balances
    .filter((b) => b.customerCode === customerCode && b.balance > 0)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const total = toNumber(amount);
  const appliedTotal = money(open.reduce((sum, inv) => sum + (toNumber(applied[inv.id] ?? "") || 0), 0));
  const unapplied = Number.isNaN(total) ? 0 : money(total - appliedTotal);

  function autoApply(value: string, invoices = open) {
    const n = toNumber(value);
    if (!(n > 0)) {
      setApplied({});
      return;
    }
    const { allocations } = autoAllocate(n, invoices);
    setApplied(Object.fromEntries(allocations.map((a) => [a.invoiceId, numberText(a.amount)])));
  }

  async function save() {
    const problems: string[] = [];
    const customer = customers.find((c) => c.code === customerCode);
    if (!customer) problems.push("Choose a customer.");
    if (!(total > 0)) problems.push("Enter the amount received.");
    if (date > today) problems.push("The payment date can't be in the future.");
    if (method !== "cash" && !reference.trim())
      problems.push(method === "check" ? "Enter the check number." : "Enter the bank reference.");
    const allocations = open
      .map((inv) => ({
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber,
        amount: money(toNumber(applied[inv.id] ?? "") || 0),
        balance: inv.balance,
      }))
      .filter((a) => a.amount !== 0);
    if (allocations.some((a) => a.amount < 0)) problems.push("Applied amounts can't be negative.");
    if (allocations.some((a) => a.amount > a.balance))
      problems.push("An applied amount is more than the invoice balance.");
    if (unapplied < 0) problems.push("More is applied than the amount received.");
    if (problems.length > 0 || !customer) {
      setErrors(problems);
      return;
    }
    setErrors([]);
    setSaving(true);
    await onSave({
      customerCode: customer.code,
      customerName: customer.name,
      date,
      method,
      reference: reference.trim(),
      checkDate: method === "check" && checkDate ? checkDate : null,
      receiptNumber: receiptNumber.trim(),
      amount: money(total),
      allocations: allocations.map(({ balance, ...a }) => {
        void balance;
        return a;
      }),
      unapplied,
      notes: notes.trim(),
    });
    setSaving(false);
  }

  return (
    <Card title="Record a payment">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <FormErrors errors={errors} />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <SelectField
            label="Customer"
            value={customerCode}
            onChange={(e) => {
              setCustomerCode(e.target.value);
              setApplied({});
              setAmount("");
            }}
          >
            <option value="">Choose…</option>
            {customers.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </SelectField>
          <TextField
            label="Amount received (₱)"
            inputMode="decimal"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              autoApply(e.target.value);
            }}
          />
          <TextField
            label="Date received"
            type="date"
            max={today}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <SelectField
            label="Method"
            value={method}
            onChange={(e) => setMethod(e.target.value as PaymentRecord["method"])}
          >
            {METHODS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </SelectField>
          {method !== "cash" && (
            <TextField
              label={method === "check" ? "Bank & check no." : "Bank reference"}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          )}
          {method === "check" && (
            <TextField
              label="Check date"
              type="date"
              value={checkDate}
              onChange={(e) => setCheckDate(e.target.value)}
            />
          )}
          <TextField
            label="Receipt # (AR/OR)"
            value={receiptNumber}
            onChange={(e) => setReceiptNumber(e.target.value)}
          />
          <TextField label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>

        {customerCode && (
          <DataTable
            caption="Open invoices"
            rows={open}
            rowKey={(i) => i.id}
            empty="This customer has no open invoices; the payment will be kept as an advance."
            columns={[
              { header: "Invoice", cell: (i) => <span className="font-mono">{i.invoiceNumber}</span> },
              { header: "Date", cell: (i) => i.date },
              { header: "Due", cell: (i) => i.dueDate },
              { header: "Balance", numeric: true, cell: (i) => formatPeso(i.balance) },
              {
                header: "Apply (₱)",
                cell: (i) => (
                  <TextField
                    label=""
                    aria-label={`Apply to ${i.invoiceNumber}`}
                    inputMode="decimal"
                    className="w-32"
                    value={applied[i.id] ?? ""}
                    onChange={(e) => setApplied((a) => ({ ...a, [i.id]: e.target.value }))}
                  />
                ),
              },
            ]}
          />
        )}

        <div className="flex flex-wrap items-center gap-4">
          <Button type="submit" disabled={disabled || saving}>
            {saving ? "Saving…" : "Record payment"}
          </Button>
          {total > 0 && (
            <span className="text-sm tabular-nums">
              Applied {formatPeso(appliedTotal)} · Unapplied{" "}
              <span className={unapplied < 0 ? "font-semibold text-red-700" : "font-semibold"}>
                {formatPeso(unapplied)}
              </span>
            </span>
          )}
        </div>
      </form>
    </Card>
  );
}

function VoidPaymentForm({
  payment,
  onConfirm,
  onCancel,
}: {
  payment: StoredPayment;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState("");
  return (
    <div className="space-y-4">
      <p className="text-sm">
        {formatPeso(payment.amount)} from {payment.customerName} on {payment.date}
        {payment.reference ? ` (${payment.reference})` : ""}.
      </p>
      <TextField label="Reason (e.g. bounced check)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="danger" disabled={!reason.trim()} onClick={() => onConfirm(reason.trim())}>
          Void payment
        </Button>
      </div>
    </div>
  );
}

function ApplyAdvanceForm({
  payment,
  open,
  onConfirm,
  onCancel,
}: {
  payment: StoredPayment;
  open: InvoiceBalance[];
  onConfirm: (added: { invoiceId: string; invoiceNumber: string; amount: number }[]) => void;
  onCancel: () => void;
}) {
  const [applied, setApplied] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      autoAllocate(payment.unapplied, open).allocations.map((a) => [a.invoiceId, numberText(a.amount)]),
    ),
  );
  const [errors, setErrors] = useState<string[]>([]);
  const total = money(open.reduce((sum, inv) => sum + (toNumber(applied[inv.id] ?? "") || 0), 0));

  function confirm() {
    const added = open
      .map((inv) => ({
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber,
        amount: money(toNumber(applied[inv.id] ?? "") || 0),
        balance: inv.balance,
      }))
      .filter((a) => a.amount !== 0);
    const problems: string[] = [];
    if (added.length === 0) problems.push("Enter an amount for at least one invoice.");
    if (added.some((a) => a.amount < 0 || a.amount > a.balance))
      problems.push("Each amount must be between 0 and the invoice balance.");
    if (total > payment.unapplied) problems.push(`Only ${formatPeso(payment.unapplied)} is unapplied.`);
    if (problems.length > 0) {
      setErrors(problems);
      return;
    }
    onConfirm(
      added.map(({ balance, ...a }) => {
        void balance;
        return a;
      }),
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm">
        {payment.customerName}: {formatPeso(payment.unapplied)} unapplied from the payment of {payment.date}
        {payment.reference ? ` (${payment.reference})` : ""}.
      </p>
      <FormErrors errors={errors} />
      <DataTable
        caption="Open invoices"
        rows={open}
        rowKey={(i) => i.id}
        empty="This customer has no open invoices."
        columns={[
          { header: "Invoice", cell: (i) => <span className="font-mono">{i.invoiceNumber}</span> },
          { header: "Due", cell: (i) => i.dueDate },
          { header: "Balance", numeric: true, cell: (i) => formatPeso(i.balance) },
          {
            header: "Apply (₱)",
            cell: (i) => (
              <TextField
                label=""
                aria-label={`Apply advance to ${i.invoiceNumber}`}
                inputMode="decimal"
                className="w-28"
                value={applied[i.id] ?? ""}
                onChange={(e) => setApplied((a) => ({ ...a, [i.id]: e.target.value }))}
              />
            ),
          },
        ]}
      />
      <p className="text-sm tabular-nums">
        Applying {formatPeso(total)} · left unapplied {formatPeso(money(payment.unapplied - total))}
      </p>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button onClick={confirm} disabled={open.length === 0}>
          Apply
        </Button>
      </div>
    </div>
  );
}
