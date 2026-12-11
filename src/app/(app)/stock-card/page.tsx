"use client";

import { useEffect, useMemo, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { ExportButton } from "@/components/ExportButton";
import { Alert, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { friendlyError } from "@/lib/format";
import { monthEnd, monthLabel, monthStart, type Balances, type DatedEntry, type Month } from "@/lib/inventory/balances";
import { balancesBefore, loadEntriesBetween, usePeriods } from "@/lib/inventory/data";
import { movementBlocks, type MurEvent } from "@/lib/inventory/mur";
import { namesFrom } from "@/lib/inventory/names";
import { stockCard } from "@/lib/inventory/stockCard";
import { todayInManila, useMasters } from "@/lib/ledger/data";
import { plain, useCollection } from "@/lib/master/data";
import { formatPeso, formatQty } from "@/lib/master/form";
import { usePurchaseOrders } from "@/lib/receiving/data";

const qty = (v: number | null) => (v === null ? "" : formatQty(v));
const peso = (v: number | null) => (v === null ? "" : formatPeso(v));

/**
 * Stock card (movement), from the same movements as the MUR: per material, the beginning
 * balance, each In and Out with its cost, the running ending balance, and the remarks
 * (supplier and DR#, or RS/PO# and WS No.). Printable and downloadable.
 */
export default function StockCardPage() {
  const { can } = useCurrentUser();
  const canSeeCosts = can("viewCosts");
  const masters = useMasters();
  const { periods, error: periodsError } = usePeriods();
  const { orders } = usePurchaseOrders();
  const costsState = useCollection("materialCosts", undefined, canSeeCosts);
  const [month, setMonth] = useState<Month>(todayInManila().slice(0, 7) as Month);
  const [material, setMaterial] = useState("");
  const [data, setData] = useState<{ month: Month; before: Balances; entries: DatedEntry[] } | null>(null);
  const [error, setError] = useState<{ month: Month; text: string } | null>(null);

  // Reload only when a month is closed or reopened, not on every live update of the periods.
  const closedKey = (periods ?? [])
    .filter((p) => p.status === "closed")
    .map((p) => `${p.month}@${p.closedAt}`)
    .join(",");
  const ready = !!periods;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- closedKey covers what is used
  const stablePeriods = useMemo(() => periods, [ready, closedKey]);

  useEffect(() => {
    const current = stablePeriods;
    if (!current) return;
    let live = true;
    Promise.all([balancesBefore(month, current), loadEntriesBetween(monthStart(month), monthEnd(month))])
      .then(([before, entries]) => live && setData({ month, before, entries }))
      .catch((err) => live && setError({ month, text: friendlyError(err) }));
    return () => {
      live = false;
    };
  }, [month, stablePeriods]);

  const standard = useMemo(
    () =>
      new Map(
        (costsState.records ?? []).map((r) => [
          r.id,
          Number((plain(r.data) as { standardCost?: number }).standardCost),
        ]),
      ),
    [costsState.records],
  );
  const poPrice = useMemo(() => {
    const prices = new Map<string, number>();
    for (const o of orders ?? [])
      for (const l of o.lines)
        if (l.unitPrice !== undefined) prices.set(`${o.poNumber}|${l.materialCode}`, l.unitPrice);
    return prices;
  }, [orders]);

  const card = useMemo(() => {
    if (!data || data.month !== month || !masters.ready) return null;
    const list = [...masters.materials.values()].filter((m) => (material ? m.code === material : true));
    const blocks = movementBlocks(month, list, data.before, data.entries, namesFrom(masters)).filter(
      (b) => material || b.events.length > 0 || b.beginning !== 0,
    );
    const unitCost = (code: string, e: MurEvent) => {
      // PO prices are readable by everyone, so check the capability first.
      if (!canSeeCosts) return null;
      const delivery = e.source === "delivery" || (e.source === "reversal" && e.reversedType === "delivery");
      if (delivery && e.poNumber) {
        const price = poPrice.get(`${e.poNumber}|${code}`);
        if (price !== undefined) return price;
      }
      return standard.get(code) ?? null;
    };
    return stockCard(blocks, unitCost);
  }, [data, month, material, masters, poPrice, standard, canSeeCosts]);

  if (!can("viewInventory")) return <Alert tone="error">You don&apos;t have access to the stock card.</Alert>;

  const materials = [...masters.materials.values()].sort((a, b) => a.code.localeCompare(b.code));
  const title = `Stock card (movement) — ${monthLabel(month)}`;

  return (
    <>
      <PageHeader
        printable
        title="Stock card (movement)"
        description="Every In and Out per material for the month, from the same records as the MUR, with the running ending balance. Cost in (when you can see costs) is the PO price per item; otherwise the standard cost."
        actions={
          <>
            <ExportButton
              disabled={!card}
              fileName={`Stock card ${month}${material ? ` ${material}` : ""}.xlsx`}
              sheet={() => ({
                name: "Stock card",
                title: "Stock card (movement)",
                subtitle: [monthLabel(month)],
                columns: [
                  { header: "Code", width: 12 },
                  { header: "Description", width: 22 },
                  { header: "U/M", width: 7 },
                  { header: "Beg. bal.", width: 11 },
                  { header: "In qty", width: 10 },
                  { header: "In from", width: 20 },
                  { header: "In date", width: 11 },
                  { header: "Out qty", width: 10 },
                  { header: "Out to", width: 20 },
                  { header: "Out date", width: 11 },
                  ...(canSeeCosts
                    ? [
                        { header: "Cost (₱/cu.m)", width: 12 },
                        { header: "Total cost (₱)", width: 14 },
                      ]
                    : []),
                  { header: "End. bal.", width: 11 },
                  { header: "Remarks", width: 40 },
                ],
                rows: (card?.rows ?? []).map((r) => [
                  r.materialCode,
                  r.materialName,
                  r.unit,
                  r.beginning ?? "",
                  r.inQty ?? "",
                  r.inFrom,
                  r.inDate,
                  r.outQty ?? "",
                  r.outTo,
                  r.outDate,
                  ...(canSeeCosts ? [r.cost ?? "", r.totalCost ?? ""] : []),
                  r.ending,
                  r.remarks,
                ]),
              })}
            />
          </>
        }
      />
      <div className="space-y-4">
        {(error?.month === month || periodsError) && (
          <Alert tone="error">{error?.month === month ? error.text : periodsError}</Alert>
        )}
        <div className="flex flex-wrap gap-3 print:hidden">
          <TextField
            label="Month"
            type="month"
            value={month}
            max={todayInManila().slice(0, 7)}
            onChange={(e) => e.target.value && setMonth(e.target.value as Month)}
          />
          <SelectField label="Material" value={material} onChange={(e) => setMaterial(e.target.value)}>
            <option value="">All materials with movement</option>
            {materials.map((m) => (
              <option key={m.code} value={m.code}>
                {m.code} · {m.name}
              </option>
            ))}
          </SelectField>
        </div>
        {!card ? (
          <Spinner />
        ) : card.rows.length === 0 ? (
          <Alert tone="info">No stock movement in {monthLabel(month)}.</Alert>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white print:overflow-visible print:border-0">
            <table className="w-full text-xs print:text-[8pt]">
              <caption className="sr-only">{title}</caption>
              <thead className="bg-slate-50 text-slate-700">
                <tr className="border-b border-slate-200">
                  <th rowSpan={2} className="px-2 py-1 text-left">
                    Code
                  </th>
                  <th rowSpan={2} className="px-2 py-1 text-left">
                    Description
                  </th>
                  <th rowSpan={2} className="px-2 py-1">
                    U/M
                  </th>
                  <th rowSpan={2} className="px-2 py-1 text-right">
                    Beg. bal.
                  </th>
                  <th colSpan={3} className="border-x border-slate-200 bg-emerald-50 px-2 py-1">
                    In
                  </th>
                  <th colSpan={3} className="border-x border-slate-200 bg-rose-50 px-2 py-1">
                    Out
                  </th>
                  {canSeeCosts && (
                    <>
                      <th rowSpan={2} className="px-2 py-1 text-right">
                        Cost
                      </th>
                      <th rowSpan={2} className="px-2 py-1 text-right">
                        Total cost
                      </th>
                    </>
                  )}
                  <th rowSpan={2} className="px-2 py-1 text-right">
                    End. bal.
                  </th>
                  <th rowSpan={2} className="px-2 py-1 text-left">
                    Remarks
                  </th>
                </tr>
                <tr className="border-b border-slate-200">
                  <th className="bg-emerald-50 px-2 py-1 text-right">Qty</th>
                  <th className="bg-emerald-50 px-2 py-1 text-left">From</th>
                  <th className="bg-emerald-50 px-2 py-1">Date</th>
                  <th className="bg-rose-50 px-2 py-1 text-right">Qty</th>
                  <th className="bg-rose-50 px-2 py-1 text-left">To</th>
                  <th className="bg-rose-50 px-2 py-1">Date</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {card.rows.map((r, i) => {
                  const first = i === 0 || card.rows[i - 1].materialCode !== r.materialCode;
                  return (
                    <tr
                      key={i}
                      className={`${first ? "border-t-2 border-slate-300" : "border-t border-slate-100"} break-inside-avoid`}
                    >
                      <td className="px-2 py-1 font-mono">{first ? r.materialCode : ""}</td>
                      <td className="px-2 py-1">{first ? r.materialName : ""}</td>
                      <td className="px-2 py-1 text-center">{first ? r.unit : ""}</td>
                      <td className="px-2 py-1 text-right">{qty(r.beginning)}</td>
                      <td className="px-2 py-1 text-right">{qty(r.inQty)}</td>
                      <td className="px-2 py-1">{r.inFrom}</td>
                      <td className="px-2 py-1 whitespace-nowrap">{r.inDate}</td>
                      <td className="px-2 py-1 text-right">{qty(r.outQty)}</td>
                      <td className="px-2 py-1">{r.outTo}</td>
                      <td className="px-2 py-1 whitespace-nowrap">{r.outDate}</td>
                      {canSeeCosts && (
                        <>
                          <td className="px-2 py-1 text-right">{peso(r.cost)}</td>
                          <td className="px-2 py-1 text-right">{peso(r.totalCost)}</td>
                        </>
                      )}
                      <td className="px-2 py-1 text-right font-medium">{formatQty(r.ending)}</td>
                      <td className="px-2 py-1 text-slate-600 print:text-black">{r.remarks}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="border-t-2 border-slate-300 bg-slate-50 font-medium tabular-nums">
                {card.totals.map((t) => (
                  <tr key={t.materialCode}>
                    <td className="px-2 py-1 font-mono">{t.materialCode}</td>
                    <td className="px-2 py-1" colSpan={2}>
                      Total
                    </td>
                    <td className="px-2 py-1 text-right">{formatQty(t.beginning)}</td>
                    <td className="px-2 py-1 text-right">{formatQty(t.totalIn)}</td>
                    <td className="px-2 py-1 text-right" colSpan={2}>
                      {canSeeCosts ? peso(t.inCost) : ""}
                    </td>
                    <td className="px-2 py-1 text-right">{formatQty(t.totalOut)}</td>
                    <td className="px-2 py-1 text-right" colSpan={2}>
                      {canSeeCosts ? peso(t.outCost) : ""}
                    </td>
                    {canSeeCosts && <td colSpan={2} />}
                    <td className="px-2 py-1 text-right">{formatQty(t.ending)}</td>
                    <td />
                  </tr>
                ))}
              </tfoot>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
