"use client";

import { useMemo } from "react";
import { Alert, Card, Spinner } from "@/components/ui";
import { addMonths, monthLabel, monthOf, monthStart, monthEnd } from "@/lib/inventory/balances";
import { useLedgerSince } from "@/lib/inventory/data";
import { todayInManila, useMasters } from "@/lib/ledger/data";
import { formatQty } from "@/lib/master/form";
import { periodTotals, type MonthTotals } from "@/lib/reports/daily";

const METRICS: { key: keyof MonthTotals; title: string; note: string }[] = [
  { key: "hauled", title: "Boulders hauled", note: "Loader bucket form - boulders" },
  { key: "output", title: "Production output", note: "Aggregates on the LBA# forms" },
  { key: "withdrawn", title: "Finished goods sales", note: "Aggregates withdrawn (WS)" },
];

/** Dashboard: last month vs this month for hauling, production and withdrawals. */
export function MonthComparison() {
  const masters = useMasters();
  const today = todayInManila();
  const thisMonth = monthOf(today);
  const lastMonth = addMonths(thisMonth, -1);
  const { rows, error } = useLedgerSince(monthStart(lastMonth));

  const totals = useMemo(() => {
    if (!rows) return null;
    const isWaste = (code: string) => masters.materials.get(code)?.type === "byproduct";
    // Same day of last month, for a fair "so far" comparison (capped at its last day).
    const day = today.slice(8, 10);
    const sameDay = `${lastMonth}-${day}` > monthEnd(lastMonth) ? monthEnd(lastMonth) : `${lastMonth}-${day}`;
    return {
      last: periodTotals(rows, monthStart(lastMonth), monthEnd(lastMonth), isWaste),
      lastSoFar: periodTotals(rows, monthStart(lastMonth), sameDay, isWaste),
      current: periodTotals(rows, monthStart(thisMonth), today, isWaste),
    };
  }, [rows, masters.materials, today, thisMonth, lastMonth]);

  return (
    <Card title={`Last month vs this month (cu.m)`}>
      {error && <Alert tone="error">{error}</Alert>}
      {!totals ? (
        <Spinner />
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-4 text-xs text-slate-600" aria-hidden>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-sm bg-slate-400" />
              {monthLabel(lastMonth)}
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-sm bg-brand-600" />
              {monthLabel(thisMonth)} (to {today})
            </span>
          </div>
          <div className="grid gap-6 md:grid-cols-3">
            {METRICS.map((m) => (
              <Pair
                key={m.key}
                title={m.title}
                note={m.note}
                last={totals.last[m.key]}
                lastSoFar={totals.lastSoFar[m.key]}
                current={totals.current[m.key]}
                lastLabel={monthLabel(lastMonth)}
                currentLabel={monthLabel(thisMonth)}
              />
            ))}
          </div>
        </>
      )}
    </Card>
  );
}

function Pair({
  title,
  note,
  last,
  lastSoFar,
  current,
  lastLabel,
  currentLabel,
}: {
  title: string;
  note: string;
  last: number;
  lastSoFar: number;
  current: number;
  lastLabel: string;
  currentLabel: string;
}) {
  const max = Math.max(last, current, 1);
  const change = lastSoFar > 0 ? Math.round(((current - lastSoFar) / lastSoFar) * 100) : null;
  const bars = [
    { label: lastLabel, value: last, className: "bg-slate-400" },
    { label: `${currentLabel} so far`, value: current, className: "bg-brand-600" },
  ];
  return (
    <figure>
      <figcaption className="mb-2">
        <div className="text-sm font-medium text-slate-800">{title}</div>
        <div className="text-xs text-slate-500">{note}</div>
      </figcaption>
      <div className="space-y-2">
        {bars.map((b) => (
          <div key={b.label} className="group" title={`${b.label}: ${formatQty(b.value)} cu.m`}>
            <div className="flex justify-between text-xs text-slate-600">
              <span>{b.label}</span>
              <span className="font-medium text-slate-800 tabular-nums">{formatQty(b.value)}</span>
            </div>
            <div className="mt-0.5 h-3 rounded bg-slate-100">
              <div
                className={`h-3 rounded-r ${b.className} group-hover:opacity-80`}
                style={{ width: `${b.value > 0 ? Math.max((b.value / max) * 100, 1) : 0}%` }}
              />
            </div>
          </div>
        ))}
      </div>
      <p className="mt-2 text-xs text-slate-500">
        Same days last month: {formatQty(lastSoFar)}
        {change !== null && (
          <span className="ml-1 font-medium text-slate-700">
            ({change >= 0 ? "+" : ""}
            {change}%)
          </span>
        )}
      </p>
    </figure>
  );
}
