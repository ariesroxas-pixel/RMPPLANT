"use client";

import { useMemo, useRef, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { FormErrors } from "@/components/master/PartyForm";
import { DuplicateBadge, DuplicateWarning, EntryForm, SyncBadge } from "@/components/ledger/EntryParts";
import { parseOrThrow, useEntrySubmit } from "@/components/ledger/useEntrySubmit";
import { Alert, Card, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { activeOnly, todayInManila, useLedgerEntries, useMasters } from "@/lib/ledger/data";
import { buildDelivery, deliveryInput, duplicateQdrNumbers, type DeliveryEntry } from "@/lib/ledger/entries";
import { formatQty, toNumber } from "@/lib/master/form";
import { useOnline } from "@/lib/useOnline";

export default function DeliveriesPage() {
  const { can, actor } = useCurrentUser();
  const online = useOnline();
  const masters = useMasters();
  const { entries, error } = useLedgerEntries(["delivery", "hauling"], 200, actor);
  const today = todayInManila();

  const rawMaterials = activeOnly(masters.materials).filter(([, m]) => m.type === "raw");
  const suppliers = activeOnly(masters.suppliers);
  const [form, setForm] = useState({
    date: today,
    supplierCode: "",
    qdrNumber: "",
    plateNumber: "",
    materialCode: "",
    quantity: "",
    remarks: "",
  });
  const qdrRef = useRef<HTMLInputElement>(null);
  const set = (field: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [field]: value }));

  // Default the pick-lists once master data has loaded.
  const supplierCode = form.supplierCode || suppliers[0]?.[0] || "";
  const materialCode = form.materialCode || rawMaterials[0]?.[0] || "";

  const flow = useEntrySubmit(() => {
    // Keep date, supplier and material for the next slip; clear the rest.
    setForm((f) => ({ ...f, qdrNumber: "", plateNumber: "", quantity: "", remarks: "" }));
    qdrRef.current?.focus();
  });

  const duplicates = useMemo(() => duplicateQdrNumbers((entries ?? []).map((e) => e.entry)), [entries]);
  const deliveries = (entries ?? []).filter((e) => e.entry.type === "delivery");
  const knownPlates = useMemo(
    () => [...new Set(deliveries.map((e) => (e.entry as DeliveryEntry).plateNumber))].sort(),
    [deliveries],
  );

  if (!can("recordDeliveriesAndHauling")) {
    return <Alert tone="error">You don&apos;t have access to deliveries.</Alert>;
  }

  return (
    <>
      <PageHeader
        title="Deliveries received"
        description="Boulders and RCA delivered by suppliers, one entry per Quarry Delivery Receipt (Q.DR#)."
      />
      <div className="space-y-6">
        {!online && (
          <Alert tone="warning">
            You&apos;re offline. Keep encoding: entries are saved on this computer and sync when the connection returns.
          </Alert>
        )}
        {masters.ready && (suppliers.length === 0 || rawMaterials.length === 0) && (
          <Alert tone="warning">
            Add at least one supplier and one raw material (Boulders, RCA) in Master data first.
          </Alert>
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

        {!masters.ready ? (
          <Spinner />
        ) : (
          <EntryForm
            title="New delivery"
            onSubmit={() =>
              flow.submit(() => {
                const input = parseOrThrow(deliveryInput(today), {
                  ...form,
                  supplierCode,
                  materialCode,
                  quantity: toNumber(form.quantity),
                });
                const entry = buildDelivery(input, masters.materials);
                return {
                  entry,
                  summary: `Q.DR# ${entry.qdrNumber}: ${formatQty(entry.quantity)} cu.m ${masters.materials.get(entry.materialCode)?.name} from ${masters.suppliers.get(entry.supplierCode)?.name}`,
                };
              })
            }
          >
            <TextField
              label="Date received"
              type="date"
              max={today}
              value={form.date}
              onChange={(e) => set("date")(e.target.value)}
              required
            />
            <SelectField label="Supplier" value={supplierCode} onChange={(e) => set("supplierCode")(e.target.value)}>
              {suppliers.map(([code, s]) => (
                <option key={code} value={code}>
                  {s.name}
                </option>
              ))}
            </SelectField>
            <TextField
              ref={qdrRef}
              label="Q.DR#"
              value={form.qdrNumber}
              onChange={(e) => set("qdrNumber")(e.target.value)}
              autoComplete="off"
              required
            />
            <TextField
              label="Truck plate #"
              value={form.plateNumber}
              onChange={(e) => set("plateNumber")(e.target.value.toUpperCase())}
              list="delivery-plates"
              autoComplete="off"
              required
            />
            <datalist id="delivery-plates">
              {knownPlates.map((plate) => (
                <option key={plate} value={plate} />
              ))}
            </datalist>
            <SelectField label="Material" value={materialCode} onChange={(e) => set("materialCode")(e.target.value)}>
              {rawMaterials.map(([code, m]) => (
                <option key={code} value={code}>
                  {m.name}
                </option>
              ))}
            </SelectField>
            <TextField
              label="Quantity (cu.m)"
              inputMode="decimal"
              value={form.quantity}
              onChange={(e) => set("quantity")(e.target.value)}
              required
            />
            <TextField
              label="Remarks"
              value={form.remarks}
              onChange={(e) => set("remarks")(e.target.value)}
              className="sm:col-span-2"
            />
          </EntryForm>
        )}
        {flow.checking && <Spinner label="Checking Q.DR#…" />}

        <Card title="Recent deliveries">
          {error && <Alert tone="error">{error}</Alert>}
          {!entries ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Recent deliveries"
              rows={deliveries}
              rowKey={(e) => e.id}
              empty="No deliveries yet."
              columns={[
                { header: "Date", cell: (e) => e.entry.date, className: "whitespace-nowrap" },
                {
                  header: "Q.DR#",
                  cell: (e) => {
                    const d = e.entry as DeliveryEntry;
                    return (
                      <span className="flex flex-wrap items-center gap-1 font-mono">
                        {d.qdrNumber}
                        {duplicates.has(d.qdrNumber) && <DuplicateBadge />}
                      </span>
                    );
                  },
                },
                {
                  header: "Supplier",
                  cell: (e) => {
                    const code = (e.entry as DeliveryEntry).supplierCode;
                    return masters.suppliers.get(code)?.name ?? code;
                  },
                },
                { header: "Plate #", cell: (e) => (e.entry as DeliveryEntry).plateNumber },
                {
                  header: "Material",
                  cell: (e) => {
                    const code = (e.entry as DeliveryEntry).materialCode;
                    return masters.materials.get(code)?.name ?? code;
                  },
                },
                { header: "Qty (cu.m)", numeric: true, cell: (e) => formatQty(e.entry.quantity) },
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
