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
import { dailyProduction, dailyRaw, pivot, type DailyRow } from "@/lib/reports/daily";
import { roundQty } from "@/lib/units";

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
  const { rows, error } = useLedgerSince(from || null);

  const detail = useMemo(() => (rows ? dailyProduction(rows, from, to) : null), [rows, from, to]);
  const feed = useMemo(
    () => (rows ? dailyRaw(rows, from, to).filter((r) => r.kind === "feed") : null),
    [rows, from, to],
  );
  const name = (code: string) => masters.materials.get(code)?.name ?? code;

  const table = useMemo(() => {
    if (!detail || !feed) return null;
    const output = pivot(detail, ["production", "waste", "blending"]);
    const fed = pivot(feed, ["feed"]);
    const goods = [...new Set(detail.map((r) => r.materialCode))].sort((a, b) => name(a).localeCompare(name(b)));
    const raws = [...new Set(feed.map((r) => r.materialCode))].sort();
    const dates = [...new Set([...output.keys(), ...fed.keys()])].sort();
    const lines = dates.map((date) => {
      const day = output.get(date) ?? new Map<string, number>();
      const values = goods.map((g) => day.get(g) ?? 0);
      return {
        date,
        values,
        total: roundQty(values.reduce((s, v) => s + v, 0)),
        fed: raws.map((r) => fed.get(date)?.get(r) ?? 0),
      };
    });
    const totals = goods.map((_, i) => roundQty(lines.reduce((s, l) => s + l.values[i], 0)));
    const fedTotals = raws.map((_, i) => roundQty(lines.reduce((s, l) => s + l.fed[i], 0)));
    return { goods, raws, lines, totals, fedTotals, grand: roundQty(totals.reduce((s, v) => s + v, 0)) };
    // `name` only reads master data, which `masters` covers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, feed, masters]);

  if (!can("viewOperations")) return <Alert tone="error">You don&apos;t have access to the production summary.</Alert>;

  return (
    <>
      <PageHeader
        title="Production summary"
        description="Finished goods produced per day (cu.m), from the loader bucket forms and Mobile Automation, with the raw materials hauled to the crusher."
        actions={
          <ExportButton
            disabled={!table || !detail}
            fileName={`Production summary ${from} to ${to}.xlsx`}
            sheet={() => ({
              name: "Production",
              title: "Production summary (cu.m)",
              subtitle: [`${from} to ${to}`],
              columns: [
                { header: "Date", width: 12 },
                ...(table?.goods ?? []).map((g) => ({ header: name(g), width: 14 })),
                { header: "Total output", width: 14 },
                ...(table?.raws ?? []).map((r) => ({ header: `${name(r)} hauled`, width: 16 })),
              ],
              rows: (table?.lines ?? []).map((l) => [l.date, ...l.values, l.total, ...l.fed]),
              totalRow: table ? ["Total", ...table.totals, table.grand, ...table.fedTotals] : undefined,
            })}
          />
        }
      />
      <div className="space-y-6">
        {error && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap gap-3">
          <TextField label="From" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          <TextField label="To" type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} />
        </div>
        {!table || !detail ? (
          <Spinner />
        ) : (
          <>
            <div className="flex flex-wrap gap-3">
              {table.goods.map((g, i) => (
                <div key={g} className="rounded-lg border border-slate-200 bg-white px-4 py-3">
                  <div className="text-xs text-slate-500">{name(g)}</div>
                  <div className="text-lg font-semibold tabular-nums">{formatQty(table.totals[i])} cu.m</div>
                </div>
              ))}
            </div>
            <Card title="Output per day (cu.m)">
              <DataTable
                caption="Output per day"
                rows={table.lines}
                rowKey={(l) => l.date}
                empty="No production in this period."
                columns={[
                  { header: "Date", cell: (l) => l.date, className: "whitespace-nowrap" },
                  ...table.goods.map((g, i) => ({
                    header: name(g),
                    numeric: true,
                    cell: (l: (typeof table.lines)[number]) => (l.values[i] ? formatQty(l.values[i]) : "—"),
                  })),
                  { header: "Total", numeric: true, cell: (l) => <strong>{formatQty(l.total)}</strong> },
                  ...table.raws.map((r, i) => ({
                    header: `${name(r)} hauled`,
                    numeric: true,
                    cell: (l: (typeof table.lines)[number]) => (l.fed[i] ? formatQty(l.fed[i]) : "—"),
                  })),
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
