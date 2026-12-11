"use client";

import Link from "next/link";
import { useMemo } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { Alert, Badge, Card, PageHeader, Spinner } from "@/components/ui";
import { lateSyncs, monthLabel } from "@/lib/inventory/balances";
import { useStock } from "@/lib/inventory/useStock";
import { ENTRY_TYPE_LABELS, duplicateQdrNumbers } from "@/lib/ledger/entries";
import { plain, useCollection } from "@/lib/master/data";
import { formatPeso, formatQty } from "@/lib/master/form";
import { MATERIAL_TYPE_LABELS, materialSchema, type Material } from "@/lib/master/schemas";
import { cubicMetersToTons } from "@/lib/units";

interface Row {
  material: Material;
  quantity: number;
  tons: number | null;
  value: number | null;
  low: boolean;
}

export default function StockPage() {
  const { can } = useCurrentUser();
  const canSeeCosts = can("viewCosts");
  const stock = useStock();
  const materialsState = useCollection("materials", "code");
  const costsState = useCollection("materialCosts", undefined, canSeeCosts);

  const materials = useMemo(
    () => (materialsState.records ?? []).map((r) => materialSchema.parse(plain(r.data))),
    [materialsState.records],
  );
  const costs = useMemo(
    () => new Map((costsState.records ?? []).map((r) => [r.id, Number(r.data.standardCost)])),
    [costsState.records],
  );

  const rows: Row[] = materials
    .filter((m) => m.active || (stock.balances[m.code] ?? 0) !== 0)
    .map((material) => {
      const quantity = stock.balances[material.code] ?? 0;
      const cost = costs.get(material.code);
      return {
        material,
        quantity,
        tons:
          material.unitWeight === null
            ? null
            : quantity >= 0
              ? cubicMetersToTons(quantity, material.unitWeight)
              : -cubicMetersToTons(-quantity, material.unitWeight),
        value: canSeeCosts && cost !== undefined ? Math.round(quantity * cost * 100) / 100 : null,
        low: material.reorderPoint > 0 && quantity <= material.reorderPoint,
      };
    });
  const totalValue = rows.reduce((sum, r) => sum + (r.value ?? 0), 0);
  const pending = stock.rows.filter((r) => r.pending).length;

  const duplicates = useMemo(() => {
    const dupes = duplicateQdrNumbers(stock.rows.map((r) => r.entry));
    return stock.rows.filter((r) => "qdrNumber" in r.entry && dupes.has(r.entry.qdrNumber));
  }, [stock.rows]);
  const late = useMemo(() => lateSyncs(stock.rows), [stock.rows]);
  const nameOf = (code: string) => materials.find((m) => m.code === code)?.name ?? code;

  if (!can("viewInventory")) return <Alert tone="error">You don&apos;t have access to stock balances.</Alert>;

  return (
    <>
      <PageHeader
        printable
        title="Stock balances"
        description={
          stock.lastClosed
            ? `Closing balances of ${monthLabel(stock.lastClosed)} plus every entry since.`
            : "All entries since the opening balances."
        }
      />
      <div className="space-y-6">
        {stock.error && <Alert tone="error">{stock.error}</Alert>}
        {pending > 0 && (
          <Alert tone="info">
            Includes {pending} entr{pending === 1 ? "y" : "ies"} on this computer that {pending === 1 ? "is" : "are"}{" "}
            still waiting to sync.
          </Alert>
        )}

        <Card title="On hand now">
          {!stock.ready || !materialsState.records ? (
            <Spinner />
          ) : (
            <>
              <DataTable
                caption="Stock balances"
                rows={rows}
                rowKey={(r) => r.material.code}
                empty="No materials yet."
                columns={[
                  {
                    header: "Material",
                    className: "whitespace-nowrap",
                    cell: (r) => (
                      <>
                        <div className="font-medium">{r.material.name}</div>
                        <div className="text-xs text-slate-500">{MATERIAL_TYPE_LABELS[r.material.type]}</div>
                      </>
                    ),
                  },
                  {
                    header: "On hand (cu.m)",
                    numeric: true,
                    cell: (r) => (
                      <span className={r.quantity < 0 ? "font-semibold text-red-700" : "font-semibold"}>
                        {formatQty(r.quantity)}
                      </span>
                    ),
                  },
                  { header: "Tons", numeric: true, cell: (r) => formatQty(r.tons) },
                  ...(canSeeCosts
                    ? [{ header: "Value (std cost)", numeric: true, cell: (r: Row) => formatPeso(r.value) }]
                    : []),
                  {
                    header: "Reorder at",
                    numeric: true,
                    cell: (r) => (r.material.reorderPoint ? formatQty(r.material.reorderPoint) : "—"),
                  },
                  {
                    header: "Status",
                    cell: (r) =>
                      r.quantity < 0 ? (
                        <Badge tone="red">Negative</Badge>
                      ) : r.low ? (
                        <Badge tone="sky">Low stock</Badge>
                      ) : (
                        <Badge tone="green">OK</Badge>
                      ),
                  },
                ]}
              />
              {canSeeCosts && (
                <p className="mt-3 text-right text-sm">
                  Total value at standard cost: <span className="font-semibold">{formatPeso(totalValue)}</span>
                </p>
              )}
            </>
          )}
        </Card>

        <Card title="Flags for review">
          {!stock.ready ? (
            <Spinner />
          ) : stock.negative.length + duplicates.length + late.length === 0 ? (
            <p className="text-sm text-slate-600">Nothing to review.</p>
          ) : (
            <div className="space-y-4 text-sm">
              {stock.negative.length > 0 && (
                <section>
                  <h3 className="mb-1 font-medium text-red-800">Negative stock</h3>
                  <ul className="list-disc pl-5">
                    {stock.negative.map((flag) => (
                      <li key={flag.materialCode}>
                        {nameOf(flag.materialCode)} is at {formatQty(flag.balance)} cu.m (first below zero on{" "}
                        {flag.date}). Check for missing production or deliveries, or a survey adjustment.
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {duplicates.length > 0 && (
                <section>
                  <h3 className="mb-1 font-medium text-red-800">Duplicate Q.DR#</h3>
                  <ul className="list-disc pl-5">
                    {duplicates.map((row) => (
                      <li key={row.id}>
                        Q.DR# {"qdrNumber" in row.entry ? row.entry.qdrNumber : ""}: {ENTRY_TYPE_LABELS[row.entry.type]}{" "}
                        on {row.entry.date}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {late.length > 0 && (
                <section>
                  <h3 className="mb-1 font-medium text-amber-800">Synced late (typed offline)</h3>
                  <ul className="list-disc pl-5">
                    {late.map((flag) => (
                      <li key={flag.id}>
                        {ENTRY_TYPE_LABELS[flag.type]} dated {flag.date} reached the server {flag.hoursLate} hours after
                        it was typed.
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {(can("requestAdjustments") || can("approveAdjustments")) && (
                <p>
                  Fix wrong entries or counts in{" "}
                  <Link href="/adjustments/" className="font-medium text-brand-700 underline">
                    Adjustments
                  </Link>
                  .
                </p>
              )}
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
