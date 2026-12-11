"use client";

import { useMemo, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { ExportButton } from "@/components/ExportButton";
import { Alert, Badge, Card, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { monthOf, monthStart } from "@/lib/inventory/balances";
import { SERVE_TONE, serveStatus, useRequisitionProgress } from "@/lib/issuance/data";
import { todayInManila, useMasters } from "@/lib/ledger/data";
import { slipMeasure } from "@/lib/ledger/entries";
import { formatQty } from "@/lib/master/form";
import { roundQty } from "@/lib/units";

type Tab = "monitoring" | "log";

export default function IssuanceReportPage() {
  const { can } = useCurrentUser();
  const masters = useMasters();
  const { progress, withdrawals, error } = useRequisitionProgress();
  const today = todayInManila();
  const [tab, setTab] = useState<Tab>("monitoring");
  const [status, setStatus] = useState<"open" | "all">("open");
  const [unit, setUnit] = useState("");
  const [from, setFrom] = useState(monthStart(monthOf(today)));
  const [to, setTo] = useState(today);

  const materialName = (code: string) => masters.materials.get(code)?.name ?? code;
  const unitName = (code: string) => masters.requestingUnits.get(code)?.name ?? code;

  const lines = useMemo(
    () =>
      (progress ?? [])
        .filter((p) => status === "all" || ["open", "in progress"].includes(serveStatus(p)))
        .filter((p) => !unit || p.requisition.unitCode === unit)
        .flatMap((p) => p.lines.map((line) => ({ p, line }))),
    [progress, status, unit],
  );
  const log = useMemo(
    () =>
      (withdrawals ?? [])
        .filter((w) => w.entry.date >= from && w.entry.date <= to)
        .filter((w) => !unit || w.entry.unitCode === unit)
        .sort((a, b) => a.entry.date.localeCompare(b.entry.date) || a.entry.docNumber.localeCompare(b.entry.docNumber)),
    [withdrawals, from, to, unit],
  );
  const logTotals = useMemo(() => {
    const map = new Map<string, number>();
    for (const w of log)
      map.set(w.entry.materialCode, roundQty((map.get(w.entry.materialCode) ?? 0) + w.entry.quantity));
    return [...map.entries()];
  }, [log]);

  if (!can("viewOperations")) return <Alert tone="error">You don&apos;t have access to issuance reports.</Alert>;

  return (
    <>
      <PageHeader
        printable
        title="Issuance monitoring"
        description="Requested vs issued vs remaining per RS / PO, and the log of every withdrawal."
        actions={
          tab === "monitoring" ? (
            <ExportButton
              disabled={!progress}
              fileName={`RS-PO monitoring ${today}.xlsx`}
              sheet={() => ({
                name: "RS-PO monitoring",
                title: "RS / PO issuance monitoring",
                subtitle: [`As of ${today}`, status === "open" ? "Open RS / PO" : "All RS / PO"],
                columns: [
                  { header: "Date", width: 12 },
                  { header: "RS/PO #", width: 16 },
                  { header: "Requested for", width: 26 },
                  { header: "Item", width: 24 },
                  { header: "Unit", width: 8 },
                  { header: "Requested", width: 12 },
                  { header: "Issued", width: 12 },
                  { header: "Remaining", width: 12 },
                  { header: "Date needed", width: 12 },
                  { header: "Requested by", width: 18 },
                  { header: "Approved by", width: 18 },
                  { header: "Status", width: 10 },
                ],
                rows: lines.map(({ p, line }) => [
                  p.requisition.date,
                  `${p.requisition.docType}# ${p.requisition.docNumber}`,
                  unitName(p.requisition.unitCode),
                  line.description || materialName(line.materialCode),
                  line.unit,
                  line.quantity,
                  line.issued,
                  line.remaining,
                  p.requisition.dateNeeded ?? "",
                  p.requisition.requestedBy,
                  p.requisition.approvedBy,
                  serveStatus(p),
                ]),
              })}
            />
          ) : (
            <ExportButton
              disabled={!withdrawals}
              fileName={`Withdrawals ${from} to ${to}.xlsx`}
              sheet={() => ({
                name: "Withdrawals",
                title: "Withdrawal log",
                subtitle: [`${from} to ${to}`, unit ? unitName(unit) : ""].filter(Boolean),
                columns: [
                  { header: "Date", width: 12 },
                  { header: "RS/PO #", width: 16 },
                  { header: "Requested for", width: 26 },
                  { header: "Material", width: 18 },
                  { header: "Issued", width: 10 },
                  { header: "Unit", width: 8 },
                  { header: "Measured (LxWxH / weighbridge)", width: 26 },
                  { header: "Net weight (t)", width: 12 },
                  { header: "Stock out (cu.m)", width: 15 },
                  { header: "WS No.", width: 14 },
                  { header: "Body# / Plate#", width: 14 },
                  { header: "Driver", width: 20 },
                  { header: "Received by", width: 20 },
                  { header: "Encoded by", width: 18 },
                ],
                rows: log.map((w) => [
                  w.entry.date,
                  `${w.entry.docType}# ${w.entry.docNumber}`,
                  unitName(w.entry.unitCode),
                  materialName(w.entry.materialCode),
                  w.entry.issuedQty,
                  w.entry.unit,
                  slipMeasure(w.entry),
                  w.entry.netWeight ?? w.entry.tons ?? "",
                  w.entry.quantity,
                  w.entry.slipNumber,
                  w.entry.plateNumber,
                  w.entry.driver ?? "",
                  w.entry.receivedBy,
                  w.entry.createdByName ?? "",
                ]),
                totalRow: [
                  "Total",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  roundQty(log.reduce((s, w) => s + (w.entry.netWeight ?? w.entry.tons ?? 0), 0)),
                  roundQty(log.reduce((s, w) => s + w.entry.quantity, 0)),
                ],
              })}
            />
          )
        }
      />
      <div className="space-y-6">
        {error && <Alert tone="error">{error}</Alert>}
        <div role="tablist" aria-label="Report" className="flex flex-wrap gap-2 print:hidden">
          {(
            [
              ["monitoring", "RS / PO monitoring"],
              ["log", "Withdrawal log"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`rounded-full border px-4 py-1.5 text-sm font-medium ${
                tab === key ? "border-brand-800 bg-brand-800 text-white" : "border-slate-300 bg-white hover:bg-slate-50"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-3 print:hidden">
          {tab === "monitoring" ? (
            <SelectField label="RS / PO" value={status} onChange={(e) => setStatus(e.target.value as "open" | "all")}>
              <option value="open">Open only</option>
              <option value="all">All</option>
            </SelectField>
          ) : (
            <>
              <TextField label="From" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
              <TextField label="To" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
            </>
          )}
          <SelectField label="Requested for" value={unit} onChange={(e) => setUnit(e.target.value)}>
            <option value="">All plants and sites</option>
            {[...masters.requestingUnits.entries()].map(([code, u]) => (
              <option key={code} value={code}>
                {u.name}
              </option>
            ))}
          </SelectField>
        </div>

        {!progress || !withdrawals ? (
          <Spinner />
        ) : tab === "monitoring" ? (
          <Card title="Requested vs issued">
            <DataTable
              caption="RS / PO monitoring"
              rows={lines}
              rowKey={({ p, line }) => `${p.requisition.id}:${line.index}`}
              empty="No RS / PO match."
              columns={[
                { header: "Date", cell: ({ p }) => p.requisition.date, className: "whitespace-nowrap" },
                {
                  header: "RS/PO #",
                  cell: ({ p }) => `${p.requisition.docType}# ${p.requisition.docNumber}`,
                  className: "font-mono whitespace-nowrap",
                },
                { header: "Requested for", cell: ({ p }) => unitName(p.requisition.unitCode) },
                { header: "Item", cell: ({ line }) => line.description || materialName(line.materialCode) },
                {
                  header: "Requested",
                  numeric: true,
                  cell: ({ line }) => `${formatQty(line.quantity)} ${line.unit}`,
                },
                { header: "Issued", numeric: true, cell: ({ line }) => formatQty(line.issued) },
                {
                  header: "Remaining",
                  numeric: true,
                  cell: ({ line }) => <strong>{formatQty(line.remaining)}</strong>,
                },
                { header: "Needed", cell: ({ p }) => p.requisition.dateNeeded ?? "—" },
                {
                  header: "Status",
                  cell: ({ p }) => <Badge tone={SERVE_TONE[serveStatus(p)]}>{serveStatus(p)}</Badge>,
                },
              ]}
            />
          </Card>
        ) : (
          <>
            <div className="flex flex-wrap gap-3">
              {logTotals.map(([code, qty]) => (
                <div key={code} className="rounded-lg border border-slate-200 bg-white px-4 py-3">
                  <div className="text-xs text-slate-500">{materialName(code)} issued</div>
                  <div className="text-lg font-semibold tabular-nums">{formatQty(qty)} cu.m</div>
                </div>
              ))}
            </div>
            <Card title={`${log.length} withdrawals`}>
              <DataTable
                caption="Withdrawal log"
                rows={log}
                rowKey={(w) => w.id}
                empty="No withdrawals in this period."
                columns={[
                  { header: "Date", cell: (w) => w.entry.date, className: "whitespace-nowrap" },
                  {
                    header: "RS/PO #",
                    cell: (w) => `${w.entry.docType}# ${w.entry.docNumber}`,
                    className: "font-mono whitespace-nowrap",
                  },
                  { header: "Requested for", cell: (w) => unitName(w.entry.unitCode) },
                  { header: "Material", cell: (w) => materialName(w.entry.materialCode) },
                  { header: "Issued", numeric: true, cell: (w) => `${formatQty(w.entry.issuedQty)} ${w.entry.unit}` },
                  {
                    header: "Qty / Vol",
                    className: "whitespace-nowrap text-xs",
                    cell: (w) => slipMeasure(w.entry),
                  },
                  { header: "Stock out (cu.m)", numeric: true, cell: (w) => formatQty(w.entry.quantity) },
                  { header: "WS No.", cell: (w) => w.entry.slipNumber, className: "font-mono whitespace-nowrap" },
                  { header: "Received by", cell: (w) => w.entry.receivedBy },
                  { header: "", cell: (w) => (w.pending ? <Badge tone="sky">waiting to sync</Badge> : null) },
                ]}
              />
            </Card>
          </>
        )}
      </div>
    </>
  );
}
