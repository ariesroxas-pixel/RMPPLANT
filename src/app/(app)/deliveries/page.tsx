"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { AddItemButton } from "@/components/master/AddItemButton";
import { FormErrors } from "@/components/master/PartyForm";
import { DuplicateBadge, DuplicateWarning, EntryForm, SyncBadge } from "@/components/ledger/EntryParts";
import { parseOrThrow, useEntrySubmit } from "@/components/ledger/useEntrySubmit";
import { Alert, Badge, Card, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { todayInManila, useLedgerEntries, useMasters } from "@/lib/ledger/data";
import {
  buildDelivery,
  deliveryInput,
  duplicateQdrNumbers,
  EntryError,
  normalizeDocNumber,
  type DeliveryEntry,
} from "@/lib/ledger/entries";
import { formatQty, toNumber } from "@/lib/master/form";
import { usePoProgress } from "@/lib/receiving/data";
import { useOnline } from "@/lib/useOnline";

export default function ReceiveDeliveryPage() {
  const { can, actor } = useCurrentUser();
  const online = useOnline();
  const masters = useMasters();
  const { entries, error } = useLedgerEntries(["delivery"], 200, actor);
  const { progress, error: poError } = usePoProgress();
  const today = todayInManila();

  const [form, setForm] = useState({
    date: today,
    poNumber: "",
    qdrNumber: "",
    plateNumber: "",
    materialCode: "",
    quantity: "",
    remarks: "",
  });
  const [added, setAdded] = useState<string | null>(null);
  const qdrRef = useRef<HTMLInputElement>(null);
  const set = (field: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [field]: value }));

  const openOrders = (progress ?? []).filter((p) => p.order.status === "open");
  const typedPo = normalizeDocNumber(form.poNumber);
  const po = typedPo ? (progress ?? []).find((p) => p.order.poNumber === typedPo) : undefined;
  const poLines = po?.lines ?? [];
  const materialCode = poLines.some((l) => l.materialCode === form.materialCode)
    ? form.materialCode
    : (poLines[0]?.materialCode ?? "");
  const line = poLines.find((l) => l.materialCode === materialCode);
  const qty = toNumber(form.quantity);
  const overBalance = line && qty > 0 && qty > line.balance;

  const flow = useEntrySubmit(() => {
    // Keep date, PO and material for the next slip; clear the rest.
    setForm((f) => ({ ...f, qdrNumber: "", plateNumber: "", quantity: "", remarks: "" }));
    qdrRef.current?.focus();
  });

  const duplicates = useMemo(() => duplicateQdrNumbers((entries ?? []).map((e) => e.entry)), [entries]);
  const deliveries = useMemo(() => entries ?? [], [entries]);
  const knownPlates = useMemo(
    () => [...new Set(deliveries.map((e) => (e.entry as DeliveryEntry).plateNumber))].sort(),
    [deliveries],
  );
  const materialName = (code: string) => masters.materials.get(code)?.name ?? code;

  if (!can("recordReceiving")) {
    return <Alert tone="error">You don&apos;t have access to receiving.</Alert>;
  }

  return (
    <>
      <PageHeader
        title="Receive delivery"
        description="Boulders and RCA delivered to RMP Plant against a purchase order, one entry per supplier DR (Q.DR#). The cu.m received is added to stock and taken off the PO balance."
        actions={
          <AddItemButton
            existingCodes={[...masters.materials.keys()]}
            onSaved={(text) => setAdded(`${text} Add it to a purchase order to receive it.`)}
          />
        }
      />
      <div className="space-y-6">
        {!online && (
          <Alert tone="warning">
            You&apos;re offline. Keep encoding: entries are saved on this computer and sync when the connection returns.
          </Alert>
        )}
        {added && <Alert tone="success">{added}</Alert>}
        {poError && <Alert tone="error">{poError}</Alert>}
        {progress && openOrders.length === 0 && (
          <Alert tone="warning">
            There are no open purchase orders. MIC staff encode the PO first in{" "}
            <Link className="underline" href="/purchase-orders/">
              Purchase order entry
            </Link>
            .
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

        {!masters.ready || !progress ? (
          <Spinner />
        ) : (
          <EntryForm
            title="New delivery"
            onSubmit={() =>
              flow.submit(() => {
                if (!po) throw new EntryError(`PO# ${typedPo || "?"} isn't encoded yet. Encode the PO first.`);
                if (po.order.status !== "open") throw new EntryError(`PO# ${po.order.poNumber} is ${po.order.status}.`);
                const input = parseOrThrow(deliveryInput(today), {
                  ...form,
                  poNumber: po.order.poNumber,
                  supplierCode: po.order.supplierCode,
                  materialCode,
                  quantity: qty,
                });
                const entry = buildDelivery(input, masters.materials);
                return {
                  entry,
                  summary: `Q.DR# ${entry.qdrNumber}: ${formatQty(entry.quantity)} cu.m ${materialName(entry.materialCode)} on PO# ${entry.poNumber}`,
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
            <TextField
              label="PO#"
              value={form.poNumber}
              onChange={(e) => set("poNumber")(e.target.value.toUpperCase())}
              list="open-pos"
              autoComplete="off"
              hint="Type the PO# to show its materials"
              required
            />
            <datalist id="open-pos">
              {openOrders.map((p) => (
                <option key={p.order.id} value={p.order.poNumber}>
                  {masters.suppliers.get(p.order.supplierCode)?.name ?? p.order.supplierCode}
                </option>
              ))}
            </datalist>
            <TextField
              label="Supplier"
              value={po ? (masters.suppliers.get(po.order.supplierCode)?.name ?? po.order.supplierCode) : ""}
              readOnly
              disabled
              hint="From the PO"
            />
            <SelectField
              label="Material"
              value={materialCode}
              onChange={(e) => set("materialCode")(e.target.value)}
              disabled={!po}
            >
              {poLines.length === 0 && <option value="">Type a PO# first</option>}
              {poLines.map((l) => (
                <option key={l.materialCode} value={l.materialCode}>
                  {materialName(l.materialCode)} (balance {formatQty(l.balance)} cu.m)
                </option>
              ))}
            </SelectField>
            <TextField
              ref={qdrRef}
              label="Supplier DR / Q.DR#"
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
            <TextField
              label="Quantity per DR (cu.m)"
              inputMode="decimal"
              value={form.quantity}
              onChange={(e) => set("quantity")(e.target.value)}
              required
            />
            <TextField label="Remarks" value={form.remarks} onChange={(e) => set("remarks")(e.target.value)} />
          </EntryForm>
        )}
        {flow.checking && <Spinner label="Checking Q.DR#…" />}

        {typedPo && progress && !po && (
          <Alert tone="warning">
            PO# {typedPo} isn&apos;t encoded yet. Check the number, or encode it in{" "}
            <Link className="underline" href="/purchase-orders/">
              Purchase order entry
            </Link>
            .
          </Alert>
        )}
        {po && (
          <Card title={`PO# ${po.order.poNumber} · ${po.order.date}`}>
            {po.order.status !== "open" && (
              <Alert tone="warning">This PO is {po.order.status}; deliveries can&apos;t be received on it.</Alert>
            )}
            {overBalance && (
              <Alert tone="warning">
                {formatQty(qty)} cu.m is more than the {formatQty(line.balance)} cu.m left on the PO. It can still be
                saved; the PO will show an over-delivery.
              </Alert>
            )}
            <DataTable
              caption={`Materials on PO# ${po.order.poNumber}`}
              rows={po.lines}
              rowKey={(l) => l.materialCode}
              columns={[
                { header: "Material", cell: (l) => materialName(l.materialCode) },
                { header: "Ordered (cu.m)", numeric: true, cell: (l) => formatQty(l.quantity) },
                { header: "Delivered", numeric: true, cell: (l) => formatQty(l.delivered) },
                {
                  header: "Balance",
                  numeric: true,
                  cell: (l) => <span className={l.balance < 0 ? "text-red-700" : ""}>{formatQty(l.balance)}</span>,
                },
                { header: "%", numeric: true, cell: (l) => `${l.percent}%` },
              ]}
            />
          </Card>
        )}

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
                  header: "PO#",
                  cell: (e) => (e.entry as DeliveryEntry).poNumber || <Badge>none</Badge>,
                  className: "font-mono",
                },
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
                { header: "Material", cell: (e) => materialName((e.entry as DeliveryEntry).materialCode) },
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
