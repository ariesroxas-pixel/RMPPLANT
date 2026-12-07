"use client";

import { useMemo, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { Alert, Button, Card, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import {
  AGING_BUCKETS,
  AGING_LABELS,
  agingReport,
  invoiceBalances,
  money,
  statementOfAccount,
  type AgingRow,
} from "@/lib/billing/billing";
import { useCompanySettings, useInvoices, usePayments } from "@/lib/billing/data";
import { buildTableWorkbook } from "@/lib/billing/excelExport";
import { friendlyError } from "@/lib/format";
import { addMonths, monthStart } from "@/lib/inventory/balances";
import { todayInManila, useMasters } from "@/lib/ledger/data";
import { downloadFile } from "@/lib/master/excel";
import { formatPeso } from "@/lib/master/form";

export default function ReceivablesPage() {
  const { can } = useCurrentUser();
  const masters = useMasters();
  const settings = useCompanySettings();
  const { items: invoices, error } = useInvoices();
  const { items: payments } = usePayments();
  const today = todayInManila();
  const [asOf, setAsOf] = useState(today);
  const [customerCode, setCustomerCode] = useState("");
  const [from, setFrom] = useState(monthStart(addMonths(today.slice(0, 7), -2)));
  const [to, setTo] = useState(today);
  const [message, setMessage] = useState<string | null>(null);

  const balances = useMemo(() => invoiceBalances(invoices ?? [], payments ?? []), [invoices, payments]);
  const aging = useMemo(() => agingReport(balances, payments ?? [], asOf), [balances, payments, asOf]);
  const totals = useMemo(() => {
    const sum = (key: keyof Omit<AgingRow, "customerCode">) => money(aging.reduce((s, r) => s + r[key], 0));
    return {
      ...Object.fromEntries(AGING_BUCKETS.map((b) => [b, sum(b)])),
      total: sum("total"),
      unapplied: sum("unapplied"),
    } as Omit<AgingRow, "customerCode">;
  }, [aging]);
  const statement = useMemo(
    () =>
      customerCode && invoices && payments
        ? statementOfAccount(
            customerCode,
            // Same-day items appear in the order they were recorded (the sort is stable).
            [...invoices].sort((a, b) => a.seq - b.seq),
            [...payments].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? ""))),
            from,
            to,
          )
        : null,
    [customerCode, invoices, payments, from, to],
  );

  if (!can("manageBilling")) return <Alert tone="error">You don&apos;t have access to receivables.</Alert>;
  if (!invoices || !payments || !masters.ready || !settings) return <Spinner />;

  const name = (code: string) => masters.customers.get(code)?.name ?? code;
  const company = settings.companyName || "CP Inventory";

  async function exportAging() {
    try {
      const buffer = await buildTableWorkbook({
        name: "AR Aging",
        title: `${company} — Accounts Receivable Aging`,
        subtitle: [`As of ${asOf}`],
        columns: [
          { header: "Customer", width: 34 },
          ...AGING_BUCKETS.map((b) => ({ header: AGING_LABELS[b], money: true, width: 15 })),
          { header: "Total outstanding", money: true, width: 18 },
          { header: "Unapplied payments", money: true, width: 18 },
        ],
        rows: aging.map((r) => [name(r.customerCode), ...AGING_BUCKETS.map((b) => r[b]), r.total, r.unapplied]),
        totalRow: ["Total", ...AGING_BUCKETS.map((b) => totals[b]), totals.total, totals.unapplied],
      });
      downloadFile(buffer, `AR-Aging_${asOf}.xlsx`);
    } catch (err) {
      setMessage(friendlyError(err));
    }
  }

  async function exportStatement() {
    if (!statement) return;
    const customer = masters.customers.get(statement.customerCode);
    try {
      const buffer = await buildTableWorkbook({
        name: "Statement",
        title: `${company} — Statement of Account`,
        subtitle: [
          `Customer: ${customer?.name ?? statement.customerCode}${customer?.address ? `, ${customer.address}` : ""}`,
          `Period: ${statement.from} to ${statement.to}`,
        ],
        columns: [
          { header: "Date", width: 12 },
          { header: "Reference", width: 16 },
          { header: "Description", width: 30 },
          { header: "Charges", money: true, width: 15 },
          { header: "Payments", money: true, width: 15 },
          { header: "Balance", money: true, width: 15 },
        ],
        rows: [
          [statement.from, "", "Balance brought forward", "", "", statement.opening],
          ...statement.lines.map((l) => [l.date, l.reference, l.description, l.debit || "", l.credit || "", l.balance]),
        ],
        totalRow: ["", "", "Amount due", "", "", statement.closing],
      });
      downloadFile(buffer, `SOA_${statement.customerCode}_${statement.to}.xlsx`);
    } catch (err) {
      setMessage(friendlyError(err));
    }
  }

  return (
    <>
      <PageHeader
        title="Receivables & SOA"
        description="What each customer owes and how overdue it is, and their Statement of Account."
      />
      <div className="space-y-6">
        {(error || message) && <Alert tone="error">{error ?? message}</Alert>}

        <section className="print:hidden">
          <Card
            title="Accounts receivable aging"
            actions={
              <div className="flex items-end gap-2">
                <TextField label="As of" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value || today)} />
                <Button variant="secondary" onClick={() => void exportAging()}>
                  Download Excel
                </Button>
              </div>
            }
          >
            <DataTable
              caption="AR aging"
              rows={aging}
              rowKey={(r) => r.customerCode}
              empty="No outstanding balances."
              columns={[
                {
                  header: "Customer",
                  cell: (r) => (
                    <button
                      type="button"
                      className="text-left font-medium text-sky-700 underline"
                      onClick={() => setCustomerCode(r.customerCode)}
                    >
                      {name(r.customerCode)}
                    </button>
                  ),
                },
                ...AGING_BUCKETS.map((b) => ({
                  header: AGING_LABELS[b],
                  numeric: true,
                  cell: (r: AgingRow) =>
                    r[b] ? <span className={b === "current" ? "" : "text-red-700"}>{formatPeso(r[b])}</span> : "—",
                })),
                {
                  header: "Total",
                  numeric: true,
                  cell: (r) => <span className="font-semibold">{formatPeso(r.total)}</span>,
                },
                { header: "Unapplied", numeric: true, cell: (r) => (r.unapplied ? formatPeso(r.unapplied) : "—") },
              ]}
            />
            {aging.length > 0 && (
              <p className="mt-3 text-right text-sm">
                Total receivables: <span className="font-semibold">{formatPeso(totals.total)}</span>
                {totals.total - totals.current > 0 && (
                  <>
                    {" "}
                    · overdue{" "}
                    <span className="font-semibold text-red-700">
                      {formatPeso(money(totals.total - totals.current))}
                    </span>
                  </>
                )}
              </p>
            )}
          </Card>
        </section>

        <Card title="Statement of Account">
          <div className="mb-4 flex flex-wrap items-end gap-3 print:hidden">
            <SelectField
              label="Customer"
              value={customerCode}
              onChange={(e) => setCustomerCode(e.target.value)}
              className="min-w-64"
            >
              <option value="">Choose…</option>
              {[...masters.customers].map(([code, c]) => (
                <option key={code} value={code}>
                  {c.name}
                </option>
              ))}
            </SelectField>
            <TextField label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            <TextField label="To" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            {statement && (
              <>
                <Button variant="secondary" onClick={() => void exportStatement()}>
                  Download Excel
                </Button>
                <Button onClick={() => window.print()}>Print</Button>
              </>
            )}
          </div>
          {statement && (
            <div className="text-sm">
              <div className="mb-4 hidden print:block">
                <p className="text-lg font-bold">{company}</p>
                <p>{settings.address}</p>
                <p className="mt-3 text-base font-semibold">STATEMENT OF ACCOUNT</p>
              </div>
              <p className="mb-3">
                <span className="font-medium">{name(statement.customerCode)}</span> · {statement.from} to {statement.to}
              </p>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-y border-slate-300 text-left text-xs text-slate-600 uppercase">
                    <th className="py-1.5 pr-3">Date</th>
                    <th className="py-1.5 pr-3">Reference</th>
                    <th className="py-1.5 pr-3">Description</th>
                    <th className="py-1.5 pr-3 text-right">Charges</th>
                    <th className="py-1.5 pr-3 text-right">Payments</th>
                    <th className="py-1.5 text-right">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-slate-100">
                    <td className="py-1 pr-3">{statement.from}</td>
                    <td />
                    <td className="py-1 pr-3 italic">Balance brought forward</td>
                    <td />
                    <td />
                    <td className="py-1 text-right tabular-nums">{formatPeso(statement.opening)}</td>
                  </tr>
                  {statement.lines.map((line, i) => (
                    <tr key={i} className="border-b border-slate-100">
                      <td className="py-1 pr-3 whitespace-nowrap">{line.date}</td>
                      <td className="py-1 pr-3 font-mono">{line.reference}</td>
                      <td className="py-1 pr-3">{line.description}</td>
                      <td className="py-1 pr-3 text-right tabular-nums">{line.debit ? formatPeso(line.debit) : ""}</td>
                      <td className="py-1 pr-3 text-right tabular-nums">
                        {line.credit ? formatPeso(line.credit) : ""}
                      </td>
                      <td className="py-1 text-right tabular-nums">{formatPeso(line.balance)}</td>
                    </tr>
                  ))}
                  <tr className="border-t-2 border-slate-400 font-semibold">
                    <td colSpan={5} className="py-1.5 pr-3 text-right">
                      Amount due as of {statement.to}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">{formatPeso(statement.closing)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
