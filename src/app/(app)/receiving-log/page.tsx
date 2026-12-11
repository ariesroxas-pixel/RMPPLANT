"use client";

import { useMemo, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { ExportButton } from "@/components/ExportButton";
import { Alert, Badge, Card, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { monthOf, monthStart } from "@/lib/inventory/balances";
import { todayInManila, useMasters } from "@/lib/ledger/data";
import { describeVolume } from "@/lib/ledger/entries";
import { formatQty } from "@/lib/master/form";
import { usePurchaseOrders, useDeliveries } from "@/lib/receiving/data";
import { roundQty } from "@/lib/units";

export default function ReceivingLogPage() {
  const { can } = useCurrentUser();
  const masters = useMasters();
  const { deliveries, error } = useDeliveries();
  const { orders } = usePurchaseOrders();
  const today = todayInManila();
  const [from, setFrom] = useState(monthStart(monthOf(today)));
  const [to, setTo] = useState(today);
  const [supplier, setSupplier] = useState("");
  const [material, setMaterial] = useState("");
  const [poNumber, setPoNumber] = useState("");

  const poById = useMemo(() => new Map((orders ?? []).map((o) => [o.id, o.poNumber])), [orders]);
  const rows = useMemo(
    () =>
      (deliveries ?? [])
        .map((d) => ({ ...d, po: (d.poId && poById.get(d.poId)) || d.entry.poNumber || "" }))
        .filter((d) => d.entry.date >= from && d.entry.date <= to)
        .filter((d) => !supplier || d.entry.supplierCode === supplier)
        .filter((d) => !material || d.entry.materialCode === material)
        .filter((d) => !poNumber || d.po.includes(poNumber.trim().toUpperCase()))
        .sort((a, b) => a.entry.date.localeCompare(b.entry.date) || a.entry.qdrNumber.localeCompare(b.entry.qdrNumber)),
    [deliveries, poById, from, to, supplier, material, poNumber],
  );
  const totals = useMemo(() => {
    const map = new Map<string, number>();
    for (const d of rows)
      map.set(d.entry.materialCode, roundQty((map.get(d.entry.materialCode) ?? 0) + d.entry.quantity));
    return [...map.entries()];
  }, [rows]);

  if (!can("viewOperations")) return <Alert tone="error">You don&apos;t have access to the receiving log.</Alert>;

  const supplierName = (code: string) => masters.suppliers.get(code)?.name ?? code;
  const materialName = (code: string) => masters.materials.get(code)?.name ?? code;
  const raw = [...masters.materials.values()].filter((m) => m.type === "raw");

  return (
    <>
      <PageHeader
        printable
        title="Receiving log report"
        description="Every delivery received at RMP Plant, by date, supplier and PO."
        actions={
          <ExportButton
            disabled={!deliveries}
            fileName={`Receiving log ${from} to ${to}.xlsx`}
            sheet={() => ({
              name: "Receiving log",
              title: "Receiving log report",
              subtitle: [
                `${from} to ${to}`,
                [supplier && supplierName(supplier), material && materialName(material), poNumber && `PO# ${poNumber}`]
                  .filter(Boolean)
                  .join(" · "),
              ].filter(Boolean),
              columns: [
                { header: "Date", width: 12 },
                { header: "PO#", width: 16 },
                { header: "Q.DR#", width: 14 },
                { header: "Supplier", width: 28 },
                { header: "Plate #", width: 12 },
                { header: "Material", width: 18 },
                { header: "Measured (LxWxH / weighbridge)", width: 26 },
                { header: "Qty (cu.m)", width: 12 },
                { header: "Received by", width: 20 },
                { header: "Remarks", width: 30 },
              ],
              rows: rows.map((d) => [
                d.entry.date,
                d.po,
                d.entry.qdrNumber,
                supplierName(d.entry.supplierCode),
                d.entry.plateNumber,
                materialName(d.entry.materialCode),
                describeVolume(d.entry),
                d.entry.quantity,
                d.entry.createdByName ?? "",
                d.entry.remarks ?? "",
              ]),
              totalRow: [
                "Total",
                "",
                `${rows.length} DRs`,
                "",
                "",
                "",
                "",
                roundQty(rows.reduce((s, d) => s + d.entry.quantity, 0)),
              ],
            })}
          />
        }
      />
      <div className="space-y-6">
        {error && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap gap-3 print:hidden">
          <TextField label="From" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          <TextField label="To" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          <SelectField label="Supplier" value={supplier} onChange={(e) => setSupplier(e.target.value)}>
            <option value="">All suppliers</option>
            {[...masters.suppliers.entries()].map(([code, s]) => (
              <option key={code} value={code}>
                {s.name}
              </option>
            ))}
          </SelectField>
          <SelectField label="Material" value={material} onChange={(e) => setMaterial(e.target.value)}>
            <option value="">All materials</option>
            {raw.map((m) => (
              <option key={m.code} value={m.code}>
                {m.name}
              </option>
            ))}
          </SelectField>
          <TextField label="PO#" value={poNumber} onChange={(e) => setPoNumber(e.target.value.toUpperCase())} />
        </div>
        {totals.length > 0 && (
          <div className="flex flex-wrap gap-3">
            {totals.map(([code, qty]) => (
              <div key={code} className="rounded-lg border border-slate-200 bg-white px-4 py-3">
                <div className="text-xs text-slate-500">{materialName(code)} received</div>
                <div className="text-lg font-semibold tabular-nums">{formatQty(qty)} cu.m</div>
              </div>
            ))}
          </div>
        )}
        <Card title={`${rows.length} deliveries`}>
          {!deliveries ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Receiving log"
              rows={rows}
              rowKey={(d) => d.id}
              empty="No deliveries in this period."
              columns={[
                { header: "Date", cell: (d) => d.entry.date, className: "whitespace-nowrap" },
                { header: "PO#", cell: (d) => d.po || <Badge>none</Badge>, className: "font-mono" },
                { header: "Q.DR#", cell: (d) => d.entry.qdrNumber, className: "font-mono" },
                { header: "Supplier", cell: (d) => supplierName(d.entry.supplierCode) },
                { header: "Plate #", cell: (d) => d.entry.plateNumber },
                { header: "Material", cell: (d) => materialName(d.entry.materialCode) },
                {
                  header: "Measured",
                  cell: (d) => describeVolume(d.entry),
                  className: "whitespace-nowrap text-xs text-slate-600",
                },
                { header: "Qty (cu.m)", numeric: true, cell: (d) => formatQty(d.entry.quantity) },
                { header: "Received by", cell: (d) => d.entry.createdByName },
                { header: "Remarks", cell: (d) => d.entry.remarks },
                { header: "", cell: (d) => (d.pending ? <Badge tone="sky">waiting to sync</Badge> : null) },
              ]}
            />
          )}
        </Card>
      </div>
    </>
  );
}
