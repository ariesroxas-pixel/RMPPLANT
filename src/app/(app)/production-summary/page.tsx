"use client";

import { useMemo, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { ExportButton } from "@/components/ExportButton";
import { Alert, Card, PageHeader, Spinner, TextField } from "@/components/ui";
import { monthOf, monthStart } from "@/lib/inventory/balances";
import { useLedgerSince } from "@/lib/inventory/data";
import { todayInManila, useMasters } from "@/lib/ledger/data";
import { formatQty } from "@/lib/master/form";
import { dailyProduction, dailyRaw, productionByDay, type DailyRow, type ProductionDay } from "@/lib/reports/daily";

const KIND_LABEL: Record<DailyRow["kind"], string> = {
  production: "Production",
  waste: "Waste (estimate)",
  blending: "Blending",
  delivery: "Delivery",
  feed: "Hauled to crusher",
};

export default function ProductionSummaryPage() {
  const { can } = useCurrentUser();
  const masters = useMasters();
  const today = todayInManila();
  const [from, setFrom] = useState(monthStart(monthOf(today)));
  const [to, setTo] = useState(today);
  // An emptied "From" keeps the last date instead of loading the whole ledger.
  const [loadFrom, setLoadFrom] = useState(from);
  if (from && from !== loadFrom) setLoadFrom(from);
  const { rows, error } = useLedgerSince(loadFrom);

  const detail = useMemo(() => (rows ? dailyProduction(rows, from, to) : null), [rows, from, to]);
  const feed = useMemo(
    () => (rows ? dailyRaw(rows, from, to).filter((r) => r.kind === "feed") : null),
    [rows, from, to],
  );
  const name = (code: string) => masters.materials.get(code)?.name ?? code;

  const table = useMemo(() => {
    if (!detail || !feed) return null;
    const isWaste = (code: string) => masters.materials.get(code)?.type === "byproduct";
    return productionByDay(detail, feed, isWaste);
  }, [detail, feed, masters]);
  const pct = (v: number | null) => (v === null ? "—" : `${v.toFixed(2)}%`);

  if (!can("viewOperations")) return <Alert tone="error">You don&apos;t have access to the production summary.</Alert>;

  return (
    <>
      <PageHeader
        printable
        title="Production summary"
        description="Boulders hauled to the crusher per day, the waste, and each aggregate output with its % of (hauled − waste)."
        actions={
          <>
            <ExportButton
              disabled={!table || !detail}
              fileName={`Production summary ${from} to ${to}.xlsx`}
              sheet={() => ({
                name: "Production",
                title: "Production summary (cu.m)",
                subtitle: [`${from} to ${to}`],
                columns: [
                  { header: "Date", width: 12 },
                  { header: "Boulders hauled (cu.m)", width: 16 },
                  { header: "Waste (cu.m)", width: 12 },
                  { header: "Hauled − waste", width: 14 },
                  ...(table?.codes ?? []).flatMap((g) => [
                    { header: `${name(g)} (cu.m)`, width: 14 },
                    { header: `${name(g)} %`, width: 10 },
                  ]),
                  { header: "Total output (cu.m)", width: 16 },
                  { header: "Total %", width: 10 },
                ],
                rows: [...(table?.days ?? []), ...(table ? [table.total] : [])].map((d) => [
                  d.date,
                  d.hauled,
                  d.waste,
                  d.net,
                  ...d.outputs.flatMap((o, i) => [o, d.percents[i] ?? ""]),
                  d.totalOutput,
                  d.totalPercent ?? "",
                ]),
              })}
            />
          </>
        }
      />
      <div className="space-y-6">
        {error && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap gap-3 print:hidden">
          <TextField label="From" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          <TextField label="To" type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} />
        </div>
        {!table || !detail ? (
          <Spinner />
        ) : (
          <>
            <div className="flex flex-wrap gap-3">
              <Tile label="Boulders hauled" value={`${formatQty(table.total.hauled)} cu.m`} />
              <Tile label="Waste" value={`${formatQty(table.total.waste)} cu.m`} />
              {table.codes.map((g, i) => (
                <Tile
                  key={g}
                  label={name(g)}
                  value={`${formatQty(table.total.outputs[i])} cu.m`}
                  note={pct(table.total.percents[i])}
                />
              ))}
              <Tile
                label="Total output"
                value={`${formatQty(table.total.totalOutput)} cu.m`}
                note={pct(table.total.totalPercent)}
              />
            </div>
            <Card title="Production per day">
              <p className="mb-3 text-xs text-slate-500">
                % = aggregate output ÷ (boulders hauled − waste). Encode the day&apos;s waste first so the percentages
                are right.
              </p>
              <DataTable
                caption="Production per day"
                rows={[...table.days, ...(table.days.length > 1 ? [table.total] : [])]}
                rowKey={(d) => d.date}
                empty="No production in this period."
                columns={[
                  { header: "Date", cell: (d) => <span className="whitespace-nowrap font-medium">{d.date}</span> },
                  { header: "Boulders hauled", numeric: true, cell: (d) => formatQty(d.hauled) },
                  { header: "Waste", numeric: true, cell: (d) => formatQty(d.waste) },
                  { header: "Hauled − waste", numeric: true, cell: (d) => formatQty(d.net) },
                  ...table.codes.map((g, i) => ({
                    header: name(g),
                    numeric: true,
                    cell: (d: ProductionDay) => (
                      <>
                        <div>{d.outputs[i] ? formatQty(d.outputs[i]) : "—"}</div>
                        <div className="text-xs text-slate-500">{pct(d.percents[i])}</div>
                      </>
                    ),
                  })),
                  {
                    header: "Total output",
                    numeric: true,
                    cell: (d) => (
                      <>
                        <strong>{formatQty(d.totalOutput)}</strong>
                        <div className="text-xs text-slate-500">{pct(d.totalPercent)}</div>
                      </>
                    ),
                  },
                ]}
              />
            </Card>
            <Card title="Details">
              <DataTable
                caption="Production details"
                rows={detail}
                rowKey={(r) => `${r.date}|${r.materialCode}|${r.kind}`}
                empty="No production in this period."
                columns={[
                  { header: "Date", cell: (r) => r.date, className: "whitespace-nowrap" },
                  { header: "Material", cell: (r) => name(r.materialCode) },
                  { header: "Source", cell: (r) => KIND_LABEL[r.kind] },
                  { header: "Buckets", numeric: true, cell: (r) => (r.cell.buckets ? formatQty(r.cell.buckets) : "—") },
                  {
                    header: "Tonnes (Mobile Automation)",
                    numeric: true,
                    cell: (r) => (r.cell.tons ? formatQty(r.cell.tons) : "—"),
                  },
                  { header: "Volume (cu.m)", numeric: true, cell: (r) => formatQty(r.cell.quantity) },
                  { header: "Forms", numeric: true, cell: (r) => r.cell.entries },
                ]}
              />
            </Card>
          </>
        )}
      </div>
    </>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{value}</div>
      {note && <div className="text-xs text-slate-500 tabular-nums">{note}</div>}
    </div>
  );
}
