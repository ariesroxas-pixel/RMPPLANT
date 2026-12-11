"use client";

import { useMemo, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { ExportButton } from "@/components/ExportButton";
import { Alert, Badge, Button, Card, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { todayInManila, useMasters } from "@/lib/ledger/data";
import { formatQty } from "@/lib/master/form";
import { STATUS_TONE, usePoProgress, type PoLineProgress, type PoProgress } from "@/lib/receiving/data";
import { roundQty } from "@/lib/units";

interface Row {
  po: PoProgress;
  line: PoLineProgress;
}

function ProgressBar({ percent }: { percent: number }) {
  const width = Math.max(0, Math.min(100, percent));
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 w-24 overflow-hidden rounded bg-slate-200" aria-hidden>
        <div className={`h-full ${percent > 100 ? "bg-amber-500" : "bg-brand-600"}`} style={{ width: `${width}%` }} />
      </div>
      <span className="tabular-nums">{percent}%</span>
    </div>
  );
}

export default function PoMonitoringPage() {
  const { can } = useCurrentUser();
  const masters = useMasters();
  const { progress, error } = usePoProgress();
  const [status, setStatus] = useState<"open" | "all">("open");
  const [supplier, setSupplier] = useState("");
  const [material, setMaterial] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const term = search.trim().toUpperCase();

  const rows = useMemo<Row[]>(
    () =>
      (progress ?? [])
        // A PO# search looks through every PO, open or not.
        .filter((p) => (term ? p.order.poNumber.includes(term) : status === "open" ? p.order.status === "open" : true))
        .filter((p) => !supplier || p.order.supplierCode === supplier)
        .flatMap((po) => po.lines.map((line) => ({ po, line })))
        .filter((r) => !material || r.line.materialCode === material),
    [progress, status, supplier, material, term],
  );

  const totals = useMemo(() => {
    const byMaterial = new Map<string, { ordered: number; delivered: number; balance: number }>();
    for (const { line } of rows) {
      const t = byMaterial.get(line.materialCode) ?? { ordered: 0, delivered: 0, balance: 0 };
      t.ordered = roundQty(t.ordered + line.quantity);
      t.delivered = roundQty(t.delivered + line.delivered);
      t.balance = roundQty(t.balance + line.balance);
      byMaterial.set(line.materialCode, t);
    }
    return [...byMaterial.entries()];
  }, [rows]);

  if (!can("viewOperations")) return <Alert tone="error">You don&apos;t have access to PO monitoring.</Alert>;

  const supplierName = (code: string) => masters.suppliers.get(code)?.name ?? code;
  const materialName = (code: string) => masters.materials.get(code)?.name ?? code;
  const chosen = (progress ?? []).find((p) => p.order.id === selected);
  const suppliers = [...new Set((progress ?? []).map((p) => p.order.supplierCode))];
  const materials = [...new Set((progress ?? []).flatMap((p) => p.lines.map((l) => l.materialCode)))];

  return (
    <>
      <PageHeader
        printable
        title="Purchase order monitoring"
        description="Ordered vs delivered vs balance (cu.m) per purchase order. Each supplier DR received is taken off the PO."
        actions={
          <div className="flex flex-wrap gap-2">
            <ExportButton
              disabled={!progress}
              fileName={`PO monitoring ${todayInManila()}.xlsx`}
              sheet={() => ({
                name: "PO monitoring",
                title: "Purchase order monitoring",
                subtitle: [`As of ${todayInManila()}`, status === "open" ? "Open POs" : "All POs"],
                columns: [
                  { header: "PO date", width: 12 },
                  { header: "PO#", width: 16 },
                  { header: "Supplier", width: 28 },
                  { header: "Material", width: 20 },
                  { header: "Ordered (cu.m)", width: 15 },
                  { header: "Delivered (cu.m)", width: 16 },
                  { header: "Balance (cu.m)", width: 15 },
                  { header: "%", width: 8 },
                  { header: "Status", width: 10 },
                ],
                rows: rows.map(({ po, line }) => [
                  po.order.date,
                  po.order.poNumber,
                  supplierName(po.order.supplierCode),
                  materialName(line.materialCode),
                  line.quantity,
                  line.delivered,
                  line.balance,
                  line.percent,
                  po.order.status,
                ]),
              })}
            />
          </div>
        }
      />
      <div className="space-y-6">
        {error && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap gap-3 print:hidden">
          <TextField
            label="Find PO#"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="e.g. PO-1001"
          />
          <SelectField label="POs" value={status} onChange={(e) => setStatus(e.target.value as "open" | "all")}>
            <option value="open">Open only</option>
            <option value="all">All (open, closed, cancelled)</option>
          </SelectField>
          <SelectField label="Supplier" value={supplier} onChange={(e) => setSupplier(e.target.value)}>
            <option value="">All suppliers</option>
            {suppliers.map((code) => (
              <option key={code} value={code}>
                {supplierName(code)}
              </option>
            ))}
          </SelectField>
          <SelectField label="Material" value={material} onChange={(e) => setMaterial(e.target.value)}>
            <option value="">All materials</option>
            {materials.map((code) => (
              <option key={code} value={code}>
                {materialName(code)}
              </option>
            ))}
          </SelectField>
        </div>

        {!progress ? (
          <Spinner />
        ) : (
          <>
            {totals.length > 0 && (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {totals.map(([code, t]) => (
                  <div key={code} className="rounded-lg border border-slate-200 bg-white p-4">
                    <div className="text-sm font-medium text-slate-600">{materialName(code)}</div>
                    <div className="mt-1 text-2xl font-semibold tabular-nums">{formatQty(t.balance)} cu.m</div>
                    <div className="text-xs text-slate-500">
                      balance · ordered {formatQty(t.ordered)} · delivered {formatQty(t.delivered)}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <Card title="PO lines">
              <DataTable
                caption="PO lines"
                rows={rows}
                rowKey={(r) => `${r.po.order.id}:${r.line.materialCode}`}
                empty="No purchase orders match."
                columns={[
                  { header: "PO date", cell: (r) => r.po.order.date, className: "whitespace-nowrap" },
                  { header: "PO#", cell: (r) => r.po.order.poNumber, className: "font-mono" },
                  { header: "Supplier", cell: (r) => supplierName(r.po.order.supplierCode) },
                  { header: "Material", cell: (r) => materialName(r.line.materialCode) },
                  { header: "Ordered", numeric: true, cell: (r) => formatQty(r.line.quantity) },
                  { header: "Delivered", numeric: true, cell: (r) => formatQty(r.line.delivered) },
                  {
                    header: "Balance",
                    numeric: true,
                    cell: (r) => (
                      <span className={r.line.balance < 0 ? "text-red-700" : ""}>{formatQty(r.line.balance)}</span>
                    ),
                  },
                  { header: "Progress", cell: (r) => <ProgressBar percent={r.line.percent} /> },
                  {
                    header: "Status",
                    cell: (r) => <Badge tone={STATUS_TONE[r.po.order.status]}>{r.po.order.status}</Badge>,
                  },
                  {
                    header: "",
                    cell: (r) => (
                      <Button variant="ghost" onClick={() => setSelected(r.po.order.id)}>
                        DRs ({r.po.deliveries.length})
                      </Button>
                    ),
                  },
                ]}
              />
            </Card>
            {chosen && (
              <Card
                title={`Deliveries on PO# ${chosen.order.poNumber}`}
                actions={
                  <Button variant="ghost" onClick={() => setSelected(null)}>
                    Hide
                  </Button>
                }
              >
                <DataTable
                  caption={`Deliveries on PO# ${chosen.order.poNumber}`}
                  rows={[...chosen.deliveries].sort((a, b) => a.entry.date.localeCompare(b.entry.date))}
                  rowKey={(d) => d.id}
                  empty="Nothing delivered yet."
                  columns={[
                    { header: "Date", cell: (d) => d.entry.date },
                    { header: "Q.DR#", cell: (d) => d.entry.qdrNumber, className: "font-mono" },
                    { header: "Plate #", cell: (d) => d.entry.plateNumber },
                    { header: "Material", cell: (d) => materialName(d.entry.materialCode) },
                    { header: "Qty (cu.m)", numeric: true, cell: (d) => formatQty(d.entry.quantity) },
                    {
                      header: "",
                      cell: (d) => (d.pending ? <Badge tone="sky">waiting to sync</Badge> : null),
                    },
                  ]}
                />
              </Card>
            )}
          </>
        )}
      </div>
    </>
  );
}
