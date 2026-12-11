"use client";

import Link from "next/link";
import { useMemo } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { AnnouncementsCard } from "@/components/Announcements";
import { MonthComparison } from "@/components/MonthComparison";
import { SystemStatus } from "@/components/SystemStatus";
import { TodaysAlerts } from "@/components/TodaysAlerts";
import { Alert, Badge, Card, PageHeader, Spinner } from "@/components/ui";
import { useLedgerSince } from "@/lib/inventory/data";
import { useStock } from "@/lib/inventory/useStock";
import { todayInManila, useMasters } from "@/lib/ledger/data";
import { formatQty } from "@/lib/master/form";
import { MATERIAL_TYPE_LABELS, type Material } from "@/lib/master/schemas";
import {
  addDays,
  dailyProduction,
  dailyRaw,
  datesBetween,
  pivot,
  stockLevel,
  type StockLevel,
} from "@/lib/reports/daily";
import { ROLE_INFO, ROLES } from "@/lib/roles";
import { roundQty } from "@/lib/units";

const DAYS = 14;
const TYPE_ORDER: Material["type"][] = ["raw", "product", "byproduct", "blended"];
const LEVEL_BADGE: Record<StockLevel, { tone: "green" | "sky" | "red" | "slate"; label: string }> = {
  ok: { tone: "green", label: "OK" },
  reorder: { tone: "sky", label: "Reorder" },
  critical: { tone: "red", label: "CRITICAL" },
  negative: { tone: "red", label: "Negative" },
};

export default function Dashboard() {
  const { profile, can } = useCurrentUser();
  const myRoles = ROLES.filter((role) => profile.roles.includes(role));
  const canSeeStock = can("viewInventory");

  return (
    <>
      <PageHeader
        title={`Welcome, ${profile.displayName}`}
        description={`${myRoles.map((r) => ROLE_INFO[r].label).join(", ")} · Raw Material Plant Inventory Management System`}
      />
      <div className="space-y-6">
        <AnnouncementsCard />
        {canSeeStock && <StockDashboard />}
        {can("closePeriods") && <TodaysAlerts />}
        <Card title="System status">
          <SystemStatus />
        </Card>
      </div>
    </>
  );
}

function StockDashboard() {
  const masters = useMasters();
  const stock = useStock();
  const today = todayInManila();
  const from = addDays(today, -(DAYS - 1));
  const { rows, error } = useLedgerSince(from);

  const materials = useMemo(
    () =>
      [...masters.materials.values()]
        .filter((m) => m.active)
        .sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || a.name.localeCompare(b.name)),
    [masters.materials],
  );
  const levels = useMemo(
    () =>
      materials.map((m) => {
        const onHand = stock.balances[m.code] ?? 0;
        return { m, onHand, level: stockLevel(onHand, m.reorderPoint, m.criticalLevel ?? 0) };
      }),
    [materials, stock.balances],
  );
  const dates = datesBetween(from, today).reverse();
  const raw = useMemo(() => (rows ? dailyRaw(rows, from, today) : null), [rows, from, today]);
  const produced = useMemo(() => (rows ? dailyProduction(rows, from, today) : null), [rows, from, today]);
  const name = (code: string) => masters.materials.get(code)?.name ?? code;

  const critical = levels.filter((l) => l.level === "critical" || l.level === "negative");
  const reorder = levels.filter((l) => l.level === "reorder");
  const rawCodes = materials.filter((m) => m.type === "raw").map((m) => m.code);
  const goodsCodes = [
    ...new Set([
      ...materials.filter((m) => m.type === "product" || m.type === "byproduct").map((m) => m.code),
      ...(produced ?? []).map((r) => r.materialCode),
    ]),
  ];
  const delivered = raw ? pivot(raw, ["delivery"]) : null;
  const hauled = raw ? pivot(raw, ["feed"]) : null;
  const output = produced ? pivot(produced, ["production", "waste", "blending"]) : null;

  if (!masters.ready || !stock.ready) return <Spinner label="Loading stock…" />;

  return (
    <>
      {(stock.error || error) && <Alert tone="error">{stock.error ?? error}</Alert>}
      {critical.length > 0 && (
        <Alert tone="error">
          <strong>Critical stock:</strong> {critical.map((l) => `${l.m.name} ${formatQty(l.onHand)} cu.m`).join(" · ")}
        </Alert>
      )}
      {reorder.length > 0 && (
        <Alert tone="warning">
          <strong>At reorder point:</strong> {reorder.map((l) => `${l.m.name} ${formatQty(l.onHand)} cu.m`).join(" · ")}
        </Alert>
      )}

      <MonthComparison />

      <Card
        title="Stock on hand (cu.m)"
        actions={
          <Link className="text-sm text-brand-700 underline" href="/stock/">
            Stock balances
          </Link>
        }
      >
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {levels.map(({ m, onHand, level }) => (
            <div
              key={m.code}
              className={`rounded-lg border p-3 ${
                level === "critical" || level === "negative"
                  ? "border-red-300 bg-red-50"
                  : level === "reorder"
                    ? "border-amber-300 bg-amber-50"
                    : "border-slate-200 bg-white"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-slate-700">{m.name}</span>
                <Badge tone={LEVEL_BADGE[level].tone}>{LEVEL_BADGE[level].label}</Badge>
              </div>
              <div className="mt-1 text-2xl font-semibold tabular-nums">{formatQty(onHand)}</div>
              <div className="text-xs text-slate-500">
                {MATERIAL_TYPE_LABELS[m.type]} · reorder {m.reorderPoint ? formatQty(m.reorderPoint) : "—"} · critical{" "}
                {m.criticalLevel ? formatQty(m.criticalLevel) : "—"}
              </div>
            </div>
          ))}
        </div>
        {levels.length === 0 && <p className="text-sm text-slate-600">No materials yet.</p>}
        <p className="text-xs text-slate-500">
          Reorder points and critical levels are set per material in Master data → Materials.
        </p>
      </Card>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2 [&>*]:min-w-0">
        <Card title={`Raw materials received per day (last ${DAYS} days, cu.m)`}>
          {!delivered || !hauled ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Raw materials received per day"
              rows={dates}
              rowKey={(d) => d}
              columns={[
                { header: "Date", cell: (d) => d, className: "whitespace-nowrap" },
                ...rawCodes.flatMap((code) => [
                  {
                    header: `${name(code)} delivered`,
                    numeric: true,
                    cell: (d: string) => {
                      const v = delivered.get(d)?.get(code);
                      return v ? <strong>{formatQty(v)}</strong> : "—";
                    },
                  },
                  {
                    header: "to crusher",
                    numeric: true,
                    cell: (d: string) => {
                      const v = hauled.get(d)?.get(code);
                      return v ? formatQty(v) : "—";
                    },
                  },
                ]),
              ]}
            />
          )}
        </Card>

        <Card
          title={`Production output per day (last ${DAYS} days, cu.m)`}
          actions={
            <Link className="text-sm text-brand-700 underline" href="/production-summary/">
              Summary
            </Link>
          }
        >
          {!output ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Production output per day"
              rows={dates}
              rowKey={(d) => d}
              columns={[
                { header: "Date", cell: (d) => d, className: "whitespace-nowrap" },
                ...goodsCodes.map((code) => ({
                  header: name(code),
                  numeric: true,
                  cell: (d: string) => {
                    const v = output.get(d)?.get(code);
                    return v ? formatQty(v) : "—";
                  },
                })),
                {
                  header: "Total",
                  numeric: true,
                  cell: (d: string) => {
                    const day = output.get(d);
                    const total = day ? roundQty([...day.values()].reduce((s, v) => s + v, 0)) : 0;
                    return total ? <strong>{formatQty(total)}</strong> : "—";
                  },
                },
              ]}
            />
          )}
        </Card>
      </div>
    </>
  );
}
