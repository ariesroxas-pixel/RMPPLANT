"use client";

import { useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { Alert, Badge, Button, Card, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { buildTableWorkbook, type ExportSheet } from "@/lib/billing/excelExport";
import { friendlyError } from "@/lib/format";
import { applyEntries, monthOf, monthStart, type Balances } from "@/lib/inventory/balances";
import { balancesBefore, loadEntriesBetween, usePeriods, type LedgerRow } from "@/lib/inventory/data";
import { todayInManila, useMasters } from "@/lib/ledger/data";
import { ENTRY_TYPE_LABELS } from "@/lib/ledger/entries";
import { downloadFile } from "@/lib/master/excel";
import { formatQty } from "@/lib/master/form";
import {
  blendingSummary,
  crusherYield,
  haulingSummary,
  movementHistory,
  movers,
  type HaulGrouping,
} from "@/lib/reports/reports";
import { daysBetween } from "@/lib/billing/billing";

type Tab = "yield" | "blending" | "hauling" | "history" | "movers";
const TABS: { key: Tab; label: string }[] = [
  { key: "yield", label: "Crusher yield" },
  { key: "blending", label: "Blending" },
  { key: "hauling", label: "Hauling" },
  { key: "history", label: "Movement history" },
  { key: "movers", label: "Fast / slow movers" },
];

const GROUPINGS: { key: HaulGrouping; label: string }[] = [
  { key: "customer", label: "Customer" },
  { key: "hauler", label: "Hauler" },
  { key: "truck", label: "Truck" },
  { key: "material", label: "Material" },
];

function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

interface Loaded {
  from: string;
  to: string;
  rows: LedgerRow[];
  opening: Balances;
  closing: Balances;
}

const pctText = (value: number | null) => (value === null ? "—" : `${value}%`);

export default function ReportsPage() {
  const { can } = useCurrentUser();
  const masters = useMasters();
  const { periods } = usePeriods();
  const today = todayInManila();
  const [tab, setTab] = useState<Tab>("yield");
  const [from, setFrom] = useState(monthStart(monthOf(today)));
  const [to, setTo] = useState(today);
  const [grouping, setGrouping] = useState<HaulGrouping>("customer");
  const [materialCode, setMaterialCode] = useState("");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!can("viewInventory")) return <Alert tone="error">You don&apos;t have access to reports.</Alert>;
  if (!masters.ready || !periods) return <Spinner />;

  const name = (code: string) => masters.materials.get(code)?.name ?? code;
  const materialList = [...masters.materials.values()].sort((a, b) => a.name.localeCompare(b.name));
  const historyCode = materialCode || materialList[0]?.code || "";

  async function load() {
    if (from > to) {
      setError("The start date is after the end date.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Opening balance at `from` = previous month-end balances + entries earlier in that month.
      const month = monthOf(from);
      const [before, earlier, rows] = await Promise.all([
        balancesBefore(month, periods!),
        from > monthStart(month) ? loadEntriesBetween(monthStart(month), dayBefore(from)) : Promise.resolve([]),
        loadEntriesBetween(from, to),
      ]);
      const opening = applyEntries(before, earlier);
      setLoaded({ from, to, rows, opening, closing: applyEntries(opening, rows) });
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  function sheetFor(data: Loaded): ExportSheet {
    const period = `${data.from} to ${data.to}`;
    switch (tab) {
      case "yield": {
        const y = crusherYield(data.rows, masters.materials);
        return {
          name: "Crusher yield",
          title: "Crusher yield",
          subtitle: [period, `Yield ${pctText(y.yieldPct)} · estimated waste ${pctText(y.wastePct)} of feed`],
          columns: [
            { header: "Section", width: 16 },
            { header: "Material", width: 26 },
            { header: "Quantity (cu.m)", width: 16 },
          ],
          rows: [
            ...y.feed.map((f) => ["Feed", name(f.materialCode), f.quantity]),
            ["Feed", "Total", y.totalFeed],
            ...y.production.map((p) => ["Production", name(p.materialCode), p.quantity]),
            ["Production", "Total", y.totalProduction],
            ["Waste (estimate)", "", y.wasteEstimated],
          ],
        };
      }
      case "blending":
        return {
          name: "Blending",
          title: "Blending report",
          subtitle: [period],
          columns: [
            { header: "Design mix", width: 26 },
            { header: "Batches", width: 10 },
            { header: "Buckets", width: 10 },
            { header: "Produced (cu.m)", width: 16 },
            { header: "Inputs used (cu.m)", width: 60 },
          ],
          rows: blendingSummary(data.rows).map((b) => [
            masters.mixes.get(b.mixCode)?.name ?? b.mixCode,
            b.batches,
            b.buckets,
            b.produced,
            b.inputs.map((i) => `${name(i.materialCode)} ${i.quantity}`).join(", "),
          ]),
        };
      case "hauling":
        return {
          name: "Hauling",
          title: `Hauling by ${grouping}`,
          subtitle: [period],
          columns: [
            { header: GROUPINGS.find((g) => g.key === grouping)!.label, width: 28 },
            { header: "Trips", width: 8 },
            { header: "Quantity (cu.m)", width: 16 },
            { header: "Weighed trips", width: 14 },
            { header: "Weighbridge − truck volume (cu.m)", width: 30 },
            { header: "Variance %", width: 12 },
          ],
          rows: haulingSummary(data.rows, grouping).map((g) => [
            groupLabel(g.key),
            g.trips,
            g.quantity,
            g.weighedTrips,
            g.weighedTrips ? g.variance : "",
            g.variancePct ?? "",
          ]),
        };
      case "history":
        return {
          name: "Movement history",
          title: `Movement history — ${name(historyCode)}`,
          subtitle: [period, `Opening balance ${data.opening[historyCode] ?? 0} cu.m`],
          columns: [
            { header: "Date", width: 12 },
            { header: "Type", width: 20 },
            { header: "Reference", width: 18 },
            { header: "In (cu.m)", width: 12 },
            { header: "Out (cu.m)", width: 12 },
            { header: "Balance (cu.m)", width: 14 },
          ],
          rows: movementHistory(historyCode, data.opening[historyCode] ?? 0, data.rows).map((m) => [
            m.date,
            ENTRY_TYPE_LABELS[m.type],
            m.reference,
            m.in || "",
            m.out || "",
            m.balance,
          ]),
        };
      case "movers":
        return {
          name: "Movers",
          title: "Fast / slow-moving materials",
          subtitle: [period],
          columns: [
            { header: "Material", width: 26 },
            { header: "Out (cu.m)", width: 12 },
            { header: "Per day", width: 10 },
            { header: "On hand at end", width: 14 },
            { header: "Days of cover", width: 14 },
            { header: "Speed", width: 12 },
          ],
          rows: moversRows(data).map((m) => [
            name(m.materialCode),
            m.outflow,
            m.perDay,
            m.onHand,
            m.daysOfCover ?? "",
            m.speed,
          ]),
        };
    }
  }

  function groupLabel(key: string): string {
    if (grouping === "customer") return masters.customers.get(key)?.name ?? key;
    if (grouping === "hauler") return masters.haulers.get(key)?.name ?? key;
    if (grouping === "material") return name(key);
    return key;
  }

  function moversRows(data: Loaded) {
    return movers(data.rows, data.closing, materialList, daysBetween(data.from, data.to) + 1);
  }

  async function exportExcel() {
    if (!loaded) return;
    try {
      const sheet = sheetFor(loaded);
      downloadFile(
        await buildTableWorkbook(sheet),
        `${sheet.name.replace(/[^A-Za-z0-9]+/g, "-")}_${loaded.from}_${loaded.to}.xlsx`,
      );
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  return (
    <>
      <PageHeader title="Reports" description="Production, blending, hauling and stock movement for any date range." />
      <div className="space-y-4">
        <div role="tablist" aria-label="Report" className="flex flex-wrap gap-2">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              className={`rounded-full border px-4 py-1.5 text-sm font-medium ${tab === t.key ? "border-slate-800 bg-slate-800 text-white" : "border-slate-300 bg-white hover:bg-slate-50"}`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <Card>
          <div className="flex flex-wrap items-end gap-3">
            <TextField label="From" type="date" value={from} max={today} onChange={(e) => setFrom(e.target.value)} />
            <TextField label="To" type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} />
            {tab === "hauling" && (
              <SelectField
                label="Group by"
                value={grouping}
                onChange={(e) => setGrouping(e.target.value as HaulGrouping)}
              >
                {GROUPINGS.map((g) => (
                  <option key={g.key} value={g.key}>
                    {g.label}
                  </option>
                ))}
              </SelectField>
            )}
            {tab === "history" && (
              <SelectField label="Material" value={historyCode} onChange={(e) => setMaterialCode(e.target.value)}>
                {materialList.map((m) => (
                  <option key={m.code} value={m.code}>
                    {m.name}
                  </option>
                ))}
              </SelectField>
            )}
            <Button onClick={() => void load()} disabled={busy}>
              {busy ? "Loading…" : loaded && loaded.from === from && loaded.to === to ? "Refresh" : "Show report"}
            </Button>
            {loaded && (
              <Button variant="secondary" onClick={() => void exportExcel()}>
                Download Excel
              </Button>
            )}
          </div>
        </Card>

        {error && <Alert tone="error">{error}</Alert>}
        {busy && <Spinner label="Loading entries…" />}
        {loaded && !busy && (
          <Card title={`${TABS.find((t) => t.key === tab)!.label} · ${loaded.from} to ${loaded.to}`}>
            <ReportBody
              tab={tab}
              loaded={loaded}
              name={name}
              mixName={(code) => masters.mixes.get(code)?.name ?? code}
              grouping={grouping}
              groupLabel={groupLabel}
              historyCode={historyCode}
              moversRows={moversRows}
              materials={masters.materials}
            />
          </Card>
        )}
      </div>
    </>
  );
}

function ReportBody({
  tab,
  loaded,
  name,
  mixName,
  grouping,
  groupLabel,
  historyCode,
  moversRows,
  materials,
}: {
  tab: Tab;
  loaded: Loaded;
  name: (code: string) => string;
  mixName: (code: string) => string;
  grouping: HaulGrouping;
  groupLabel: (key: string) => string;
  historyCode: string;
  moversRows: (data: Loaded) => ReturnType<typeof movers>;
  materials: ReturnType<typeof useMasters>["materials"];
}) {
  if (tab === "yield") {
    const y = crusherYield(loaded.rows, materials);
    return (
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-4">
          {[
            ["Fed to crusher", `${formatQty(y.totalFeed)} cu.m`],
            ["Produced", `${formatQty(y.totalProduction)} cu.m`],
            ["Yield", pctText(y.yieldPct)],
            ["Waste (estimate)", `${formatQty(y.wasteEstimated)} cu.m · ${pctText(y.wastePct)}`],
          ].map(([label, value]) => (
            <div key={label} className="rounded-md bg-slate-50 p-3">
              <div className="text-xs font-medium text-slate-500">{label}</div>
              <div className="text-lg font-semibold tabular-nums">{value}</div>
            </div>
          ))}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <DataTable
            caption="Feed"
            rows={y.feed}
            rowKey={(r) => r.materialCode}
            empty="No crusher feed in this period."
            columns={[
              { header: "Fed", cell: (r) => name(r.materialCode) },
              { header: "cu.m", numeric: true, cell: (r) => formatQty(r.quantity) },
              {
                header: "Share",
                numeric: true,
                cell: (r) => pctText(y.totalFeed ? Math.round((r.quantity / y.totalFeed) * 1000) / 10 : null),
              },
            ]}
          />
          <DataTable
            caption="Production"
            rows={y.production}
            rowKey={(r) => r.materialCode}
            empty="No production in this period."
            columns={[
              { header: "Produced", cell: (r) => name(r.materialCode) },
              { header: "cu.m", numeric: true, cell: (r) => formatQty(r.quantity) },
              {
                header: "% of feed",
                numeric: true,
                cell: (r) => pctText(y.totalFeed ? Math.round((r.quantity / y.totalFeed) * 1000) / 10 : null),
              },
            ]}
          />
        </div>
      </div>
    );
  }
  if (tab === "blending") {
    return (
      <DataTable
        caption="Blending"
        rows={blendingSummary(loaded.rows)}
        rowKey={(b) => b.mixCode}
        empty="No blending in this period."
        columns={[
          { header: "Design mix", cell: (b) => mixName(b.mixCode) },
          { header: "Batches", numeric: true, cell: (b) => b.batches },
          { header: "Buckets", numeric: true, cell: (b) => formatQty(b.buckets) },
          { header: "Produced (cu.m)", numeric: true, cell: (b) => formatQty(b.produced) },
          {
            header: "Inputs used (cu.m)",
            cell: (b) => b.inputs.map((i) => `${name(i.materialCode)} ${formatQty(i.quantity)}`).join(" · "),
          },
        ]}
      />
    );
  }
  if (tab === "hauling") {
    return (
      <DataTable
        caption="Hauling"
        rows={haulingSummary(loaded.rows, grouping)}
        rowKey={(g) => g.key}
        empty="No hauling in this period."
        columns={[
          { header: GROUPINGS.find((g) => g.key === grouping)!.label, cell: (g) => groupLabel(g.key) },
          { header: "Trips", numeric: true, cell: (g) => g.trips },
          { header: "Quantity (cu.m)", numeric: true, cell: (g) => formatQty(g.quantity) },
          { header: "Weighed", numeric: true, cell: (g) => g.weighedTrips },
          {
            header: "Weighbridge vs truck volume",
            numeric: true,
            cell: (g) =>
              g.weighedTrips === 0 ? (
                "—"
              ) : (
                <span className={Math.abs(g.variancePct ?? 0) >= 5 ? "font-semibold text-amber-700" : ""}>
                  {g.variance >= 0 ? "+" : ""}
                  {formatQty(g.variance)} cu.m ({pctText(g.variancePct)})
                </span>
              ),
          },
        ]}
      />
    );
  }
  if (tab === "history") {
    const opening = loaded.opening[historyCode] ?? 0;
    const history = movementHistory(historyCode, opening, loaded.rows);
    return (
      <div className="space-y-2">
        <p className="text-sm">
          Opening balance on {loaded.from}: <span className="font-semibold">{formatQty(opening)} cu.m</span> · Closing
          on {loaded.to}: <span className="font-semibold">{formatQty(loaded.closing[historyCode] ?? 0)} cu.m</span>
        </p>
        <DataTable
          caption="Movement history"
          rows={history}
          rowKey={(m) => `${m.id}-${m.in}-${m.out}`}
          empty="No movements in this period."
          columns={[
            { header: "Date", cell: (m) => m.date, className: "whitespace-nowrap" },
            { header: "Type", cell: (m) => ENTRY_TYPE_LABELS[m.type] },
            { header: "Reference", cell: (m) => m.reference },
            { header: "In", numeric: true, cell: (m) => (m.in ? formatQty(m.in) : "") },
            { header: "Out", numeric: true, cell: (m) => (m.out ? formatQty(m.out) : "") },
            {
              header: "Balance",
              numeric: true,
              cell: (m) => <span className={m.balance < 0 ? "text-red-700" : ""}>{formatQty(m.balance)}</span>,
            },
          ]}
        />
      </div>
    );
  }
  const tone = { fast: "green", medium: "sky", slow: "red", "not moving": "slate" } as const;
  return (
    <DataTable
      caption="Fast and slow movers"
      rows={moversRows(loaded)}
      rowKey={(m) => m.materialCode}
      columns={[
        { header: "Material", cell: (m) => name(m.materialCode) },
        { header: "Out (cu.m)", numeric: true, cell: (m) => formatQty(m.outflow) },
        { header: "Per day", numeric: true, cell: (m) => formatQty(m.perDay) },
        { header: "On hand at end", numeric: true, cell: (m) => formatQty(m.onHand) },
        {
          header: "Days of cover",
          numeric: true,
          cell: (m) => (m.daysOfCover === null ? "—" : formatQty(m.daysOfCover)),
        },
        { header: "Speed", cell: (m) => <Badge tone={tone[m.speed]}>{m.speed}</Badge> },
      ]}
    />
  );
}
