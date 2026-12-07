"use client";

import { useMemo, useRef, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { FormErrors } from "@/components/master/PartyForm";
import { Computed, DuplicateBadge, DuplicateWarning, EntryForm, SyncBadge } from "@/components/ledger/EntryParts";
import { parseOrThrow, useEntrySubmit } from "@/components/ledger/useEntrySubmit";
import { Alert, Badge, Card, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { salesOrderProgress } from "@/lib/billing/billing";
import { useOrderHauls, useSalesOrders } from "@/lib/billing/data";
import { activeOnly, todayInManila, useLedgerEntries, useMasters } from "@/lib/ledger/data";
import { buildHauling, duplicateQdrNumbers, haulingInput, type HaulingEntry } from "@/lib/ledger/entries";
import { formatQty, toNumber } from "@/lib/master/form";
import { cubicMetersToTons, haulQuantity } from "@/lib/units";
import { useOnline } from "@/lib/useOnline";

export default function HaulingPage() {
  const { can, actor } = useCurrentUser();
  const online = useOnline();
  const masters = useMasters();
  const { entries, error } = useLedgerEntries(["delivery", "hauling"], 200, actor);
  const today = todayInManila();

  const customers = activeOnly(masters.customers);
  const trucks = activeOnly(masters.trucks);
  const products = activeOnly(masters.materials).filter(([, m]) => m.type !== "raw");

  const [form, setForm] = useState({
    date: today,
    customerCode: "",
    customerPo: "",
    salesOrderId: "",
    qdrNumber: "",
    truckId: "",
    materialCode: "",
    weighbridgeTons: "",
    remarks: "",
  });
  const qdrRef = useRef<HTMLInputElement>(null);
  const set = (field: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [field]: value }));

  const customerCode = form.customerCode || customers[0]?.[0] || "";
  const truckId = form.truckId || trucks[0]?.[0] || "";
  const materialCode = form.materialCode || products[0]?.[0] || "";

  // Open sales orders of this customer that include this material (optional link).
  const { items: allOrders } = useSalesOrders();
  const orders = (allOrders ?? []).filter(
    (o) =>
      o.status === "open" && o.customerCode === customerCode && o.lines.some((l) => l.materialCode === materialCode),
  );
  const orderHauls = useOrderHauls(orders.map((o) => o.id));
  const salesOrderId = orders.some((o) => o.id === form.salesOrderId) ? form.salesOrderId : "";
  const remainingOn = (orderId: string) => {
    const order = orders.find((o) => o.id === orderId);
    if (!order || !orderHauls) return null;
    return salesOrderProgress(order, orderHauls).find((l) => l.materialCode === materialCode)?.remainingQty ?? null;
  };

  const flow = useEntrySubmit(() => {
    // Keep date, customer, P.O. and material; clear the slip-specific fields.
    setForm((f) => ({ ...f, qdrNumber: "", weighbridgeTons: "", remarks: "" }));
    qdrRef.current?.focus();
  });

  // Live preview of the quantity rule while typing.
  const preview = (() => {
    const truck = masters.trucks.get(truckId);
    const material = masters.materials.get(materialCode);
    if (!truck || !material) return null;
    const tons = form.weighbridgeTons.trim() === "" ? null : toNumber(form.weighbridgeTons);
    if (tons !== null && !(tons > 0)) return null;
    return {
      ...haulQuantity({ truckBodyVolume: truck.bodyVolume, unitWeight: material.unitWeight, weighbridgeTons: tons }),
      unitWeight: material.unitWeight,
    };
  })();

  const duplicates = useMemo(() => duplicateQdrNumbers((entries ?? []).map((e) => e.entry)), [entries]);
  const hauls = (entries ?? []).filter((e) => e.entry.type === "hauling");

  if (!can("recordDeliveriesAndHauling")) return <Alert tone="error">You don&apos;t have access to hauling.</Alert>;

  return (
    <>
      <PageHeader
        title="Hauling"
        description="Aggregates and base course hauled out to customers. Stock goes down when the truck leaves."
      />
      <div className="space-y-6">
        {!online && (
          <Alert tone="warning">
            You&apos;re offline. Keep encoding: entries are saved on this computer and sync when the connection returns.
          </Alert>
        )}
        {masters.ready && (customers.length === 0 || trucks.length === 0 || products.length === 0) && (
          <Alert tone="warning">Add customers, trucks and products in Master data first.</Alert>
        )}
        {flow.notice && <Alert tone="success">{flow.notice}</Alert>}
        <FormErrors errors={flow.problems} />
        {flow.duplicate && (
          <DuplicateWarning
            qdrNumber={flow.duplicate.qdrNumber}
            uses={flow.duplicate.uses}
            onConfirm={flow.confirmDuplicate}
            onCancel={flow.cancelDuplicate}
          />
        )}

        {(() => {
          const remaining = salesOrderId ? remainingOn(salesOrderId) : null;
          return remaining !== null && preview && preview.cubicMeters > remaining ? (
            <Alert tone="warning">
              This haul ({formatQty(preview.cubicMeters)} cu.m) is more than the {formatQty(Math.max(remaining, 0))}{" "}
              cu.m left on the sales order. You can still save it; billing will see the order is over-delivered.
            </Alert>
          ) : null;
        })()}
        {!masters.ready ? (
          <Spinner />
        ) : (
          <EntryForm
            title="New haul"
            onSubmit={() =>
              flow.submit(() => {
                const input = parseOrThrow(haulingInput(today), {
                  ...form,
                  customerCode,
                  truckId,
                  materialCode,
                  weighbridgeTons: form.weighbridgeTons.trim() === "" ? null : toNumber(form.weighbridgeTons),
                  salesOrderId,
                });
                const entry = buildHauling(input, masters.materials, masters.trucks);
                return {
                  entry,
                  summary: `Q.DR# ${entry.qdrNumber}: ${formatQty(entry.quantity)} cu.m ${masters.materials.get(entry.materialCode)?.name} to ${masters.customers.get(entry.customerCode)?.name} on ${entry.plateNumber}`,
                };
              })
            }
            footer={
              preview && (
                <Computed
                  label={
                    preview.basis === "weighbridge"
                      ? "Hauled (weighbridge ÷ unit weight)"
                      : "Hauled (truck body volume)"
                  }
                  value={
                    <>
                      {formatQty(preview.cubicMeters)} cu.m ·{" "}
                      {formatQty(cubicMetersToTons(preview.cubicMeters, preview.unitWeight))} t
                      {preview.basis === "weighbridge" && (
                        <span className="ml-2 text-xs text-slate-500">
                          {preview.variance >= 0 ? "+" : ""}
                          {formatQty(preview.variance)} cu.m vs truck volume
                        </span>
                      )}
                    </>
                  }
                />
              )
            }
          >
            <TextField
              label="Pick-up date"
              type="date"
              max={today}
              value={form.date}
              onChange={(e) => set("date")(e.target.value)}
              required
            />
            <SelectField label="Customer" value={customerCode} onChange={(e) => set("customerCode")(e.target.value)}>
              {customers.map(([code, c]) => (
                <option key={code} value={code}>
                  {c.name}
                </option>
              ))}
            </SelectField>
            <TextField
              label="Customer P.O. #"
              value={form.customerPo}
              onChange={(e) => set("customerPo")(e.target.value)}
              autoComplete="off"
            />
            <TextField
              ref={qdrRef}
              label="Q.DR#"
              value={form.qdrNumber}
              onChange={(e) => set("qdrNumber")(e.target.value)}
              autoComplete="off"
              required
            />
            <SelectField
              label="Truck (plate # · body volume · hauler)"
              value={truckId}
              onChange={(e) => set("truckId")(e.target.value)}
            >
              {trucks.map(([id, t]) => (
                <option key={id} value={id}>
                  {t.plateNumber} · {formatQty(t.bodyVolume)} cu.m ·{" "}
                  {masters.haulers.get(t.haulerCode)?.name ?? t.haulerCode}
                </option>
              ))}
            </SelectField>
            <SelectField label="Material" value={materialCode} onChange={(e) => set("materialCode")(e.target.value)}>
              {products.map(([code, m]) => (
                <option key={code} value={code}>
                  {m.name}
                </option>
              ))}
            </SelectField>
            <SelectField
              label="Sales order (optional)"
              value={salesOrderId}
              onChange={(e) => {
                const order = orders.find((o) => o.id === e.target.value);
                setForm((f) => ({
                  ...f,
                  salesOrderId: e.target.value,
                  customerPo: order && !f.customerPo ? order.customerPo : f.customerPo,
                }));
              }}
            >
              <option value="">{orders.length === 0 ? "No open orders for this material" : "None"}</option>
              {orders.map((o) => {
                const remaining = remainingOn(o.id);
                return (
                  <option key={o.id} value={o.id}>
                    {o.soNumber}
                    {o.customerPo ? ` · P.O. ${o.customerPo}` : ""}
                    {remaining !== null ? ` · ${formatQty(remaining)} cu.m left` : ""}
                  </option>
                );
              })}
            </SelectField>
            <TextField
              label="Weighbridge (tons)"
              inputMode="decimal"
              value={form.weighbridgeTons}
              onChange={(e) => set("weighbridgeTons")(e.target.value)}
              hint="Leave blank if not weighed"
            />
            <TextField label="Remarks" value={form.remarks} onChange={(e) => set("remarks")(e.target.value)} />
          </EntryForm>
        )}
        {flow.checking && <Spinner label="Checking Q.DR#…" />}

        <Card title="Recent hauls">
          {error && <Alert tone="error">{error}</Alert>}
          {!entries ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Recent hauls"
              rows={hauls}
              rowKey={(e) => e.id}
              empty="No hauls yet."
              columns={[
                { header: "Date", cell: (e) => e.entry.date, className: "whitespace-nowrap" },
                {
                  header: "Q.DR#",
                  cell: (e) => {
                    const h = e.entry as HaulingEntry;
                    return (
                      <span className="flex flex-wrap items-center gap-1 font-mono">
                        {h.qdrNumber}
                        {duplicates.has(h.qdrNumber) && <DuplicateBadge />}
                      </span>
                    );
                  },
                },
                {
                  header: "Customer / P.O.",
                  cell: (e) => {
                    const h = e.entry as HaulingEntry;
                    return (
                      <>
                        <div>{masters.customers.get(h.customerCode)?.name ?? h.customerCode}</div>
                        {h.customerPo && <div className="text-xs text-slate-500">P.O. {h.customerPo}</div>}
                      </>
                    );
                  },
                },
                {
                  header: "Truck",
                  cell: (e) => {
                    const h = e.entry as HaulingEntry;
                    return (
                      <>
                        <div className="font-mono">{h.plateNumber}</div>
                        <div className="text-xs text-slate-500">
                          {masters.haulers.get(h.haulerCode)?.name ?? h.haulerCode}
                        </div>
                      </>
                    );
                  },
                },
                {
                  header: "Material",
                  cell: (e) => masters.materials.get((e.entry as HaulingEntry).materialCode)?.name ?? "",
                },
                { header: "Qty (cu.m)", numeric: true, cell: (e) => formatQty(e.entry.quantity) },
                {
                  header: "Basis",
                  cell: (e) => {
                    const h = e.entry as HaulingEntry;
                    return h.basis === "weighbridge" ? (
                      <span>
                        <Badge tone="sky">Weighbridge</Badge>
                        <span className="ml-1 text-xs text-slate-500">
                          {formatQty(h.weighbridgeTons)} t · {h.variance >= 0 ? "+" : ""}
                          {formatQty(h.variance)}
                        </span>
                      </span>
                    ) : (
                      <Badge>Truck volume</Badge>
                    );
                  },
                },
                { header: "Entered by", cell: (e) => e.entry.createdByName },
                { header: "Status", cell: (e) => <SyncBadge status={e.status} error={e.error} id={e.id} /> },
              ]}
            />
          )}
        </Card>
      </div>
    </>
  );
}
