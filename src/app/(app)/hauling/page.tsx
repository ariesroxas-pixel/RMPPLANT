"use client";

import { useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { FormErrors } from "@/components/master/PartyForm";
import { CountInput, FormCode, NoteInput, cellNumber } from "@/components/ledger/CodedForm";
import { Computed, SyncBadge } from "@/components/ledger/EntryParts";
import { parseOrThrow, useEntrySubmit } from "@/components/ledger/useEntrySubmit";
import { Alert, Button, Card, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { activeOnly, todayInManila, useLedgerEntries, useMasters } from "@/lib/ledger/data";
import {
  BOULDER_SLOTS,
  EntryError,
  boulderFormInput,
  buildBoulderForm,
  slotLabel,
  type LoaderEntry,
} from "@/lib/ledger/entries";
import { formatQty } from "@/lib/master/form";
import { bucketsToCubicMeters, roundQty } from "@/lib/units";
import { useOnline } from "@/lib/useOnline";

type Row = { buckets: string; note: string };

/**
 * F-PR-3.3 Loader Bucket Form - Boulders: raw material (boulders, RCA) loaded into the crusher,
 * counted per hour from 7:00am to 7:00am. The day's total is taken out of stock.
 */
export default function BoulderFormPage() {
  const { can, actor } = useCurrentUser();
  const online = useOnline();
  const masters = useMasters();
  const { entries, error } = useLedgerEntries(["feed"], 200, actor);
  const today = todayInManila();

  const raw = activeOnly(masters.materials).filter(([, m]) => m.type === "raw");
  const operators = activeOnly(masters.operators);
  const [form, setForm] = useState({
    formNumber: "",
    date: today,
    materialCode: "",
    operatorCode: "",
    equipment: "",
    remarks: "",
  });
  const [rows, setRows] = useState<Record<string, Row>>({});
  const set = (field: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [field]: value }));
  const setRow = (slot: string, field: keyof Row) => (value: string) =>
    setRows((r) => ({ ...r, [slot]: { ...(r[slot] ?? { buckets: "", note: "" }), [field]: value } }));

  const materialCode = raw.some(([code]) => code === form.materialCode) ? form.materialCode : (raw[0]?.[0] ?? "");
  const operatorCode = form.operatorCode || (operators[0]?.[0] ?? "");
  const material = masters.materials.get(materialCode);
  const hourTotal = (slot: string) => cellNumber(rows[slot]?.buckets);
  const totalBuckets = roundQty(BOULDER_SLOTS.reduce((sum, s) => sum + (hourTotal(s.key) || 0), 0));
  const volume = (buckets: number) =>
    material && buckets > 0 ? bucketsToCubicMeters(buckets, material.bucketCapacity) : null;

  const flow = useEntrySubmit(() => {
    setRows({});
    setForm((f) => ({ ...f, formNumber: "", remarks: "" }));
  });

  if (!can("recordProduction")) return <Alert tone="error">You don&apos;t have access to loader bucket forms.</Alert>;

  function build() {
    const input = parseOrThrow(boulderFormInput(today), {
      ...form,
      materialCode,
      operatorCode,
      hours: BOULDER_SLOTS.filter((s) => rows[s.key]?.buckets.trim() || rows[s.key]?.note.trim()).map((s) => ({
        slot: s.key,
        buckets: hourTotal(s.key),
        note: rows[s.key]?.note ?? "",
      })),
    });
    const used = (entries ?? []).some(
      (e) => (e.entry as LoaderEntry).formNumber === input.formNumber && e.status !== "rejected",
    );
    if (used) throw new EntryError(`LBB# ${input.formNumber} is already encoded.`);
    const entry = buildBoulderForm(input, masters.materials);
    return {
      entry,
      summary: `LBB# ${entry.formNumber} — ${formatQty(entry.buckets)} buckets = ${formatQty(entry.quantity)} cu.m ${material?.name} to the crusher`,
    };
  }

  return (
    <>
      <PageHeader
        title="Loader Bucket Form - Boulders"
        description="Boulders or RCA loaded into the crusher, counted per hour as on the paper form. The day's total is taken out of stock."
      />
      <div className="space-y-6">
        {!online && (
          <Alert tone="warning">
            You&apos;re offline. Keep encoding: forms are saved on this computer and sync when the connection returns.
          </Alert>
        )}
        {masters.ready && raw.length === 0 && (
          <Alert tone="warning">Add the raw materials first (Master data → Materials).</Alert>
        )}
        {masters.ready && operators.length === 0 && (
          <Alert tone="warning">Add the loader operators first (Master data → Suppliers, trucks & operators).</Alert>
        )}
        {flow.notice && <Alert tone="success">{flow.notice}</Alert>}
        <FormErrors errors={flow.problems} />

        {!masters.ready ? (
          <Spinner />
        ) : (
          <form
            className="space-y-4 rounded-lg border border-slate-200 bg-white p-5"
            onSubmit={(e) => {
              e.preventDefault();
              void flow.submit(build);
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-medium">New loader bucket form - boulders</h2>
              <FormCode code="F-PR-3.3" rev="Rev. 2 10/20/2025" />
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <TextField
                label="LBB#"
                value={form.formNumber}
                onChange={(e) => set("formNumber")(e.target.value.toUpperCase())}
                maxLength={30}
                required
              />
              <TextField
                label="Date"
                type="date"
                max={today}
                value={form.date}
                onChange={(e) => set("date")(e.target.value)}
                hint="The day the 7:00am shift started"
                required
              />
              <SelectField label="Operator" value={operatorCode} onChange={(e) => set("operatorCode")(e.target.value)}>
                {operators.map(([code, o]) => (
                  <option key={code} value={code}>
                    {o.name}
                  </option>
                ))}
              </SelectField>
              <SelectField label="Material" value={materialCode} onChange={(e) => set("materialCode")(e.target.value)}>
                {raw.map(([code, m]) => (
                  <option key={code} value={code}>
                    {m.name}
                  </option>
                ))}
              </SelectField>
              <TextField
                label="Loader / equipment no."
                value={form.equipment}
                onChange={(e) => set("equipment")(e.target.value)}
                hint="Optional"
                maxLength={30}
              />
            </div>

            <div className="overflow-x-auto rounded-md border border-slate-200">
              <table className="w-full text-sm">
                <caption className="sr-only">Buckets per hour</caption>
                <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Time</th>
                    <th className="px-3 py-2 text-right">No. of bucket load</th>
                    <th className="px-3 py-2 text-right">Total (m3)</th>
                    <th className="px-3 py-2">Issues during loading activity</th>
                  </tr>
                </thead>
                <tbody>
                  {BOULDER_SLOTS.map((s) => {
                    const m3 = volume(hourTotal(s.key));
                    return (
                      <tr key={s.key} className="border-t border-slate-100">
                        <td className="px-3 py-1 whitespace-nowrap text-slate-700">{s.label}</td>
                        <td className="px-3 py-1 text-right">
                          <CountInput
                            label={`Buckets ${s.label}`}
                            value={rows[s.key]?.buckets ?? ""}
                            onChange={setRow(s.key, "buckets")}
                          />
                        </td>
                        <td className="px-3 py-1 text-right text-slate-600 tabular-nums">
                          {m3 !== null ? formatQty(m3) : ""}
                        </td>
                        <td className="px-3 py-1">
                          <NoteInput
                            label={`Issues ${s.label}`}
                            value={rows[s.key]?.note ?? ""}
                            onChange={setRow(s.key, "note")}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <TextField
                label="Remarks"
                value={form.remarks}
                onChange={(e) => set("remarks")(e.target.value)}
                className="sm:col-span-2"
                maxLength={200}
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit">Save form</Button>
              <Computed
                label="Total hauled (taken out of stock)"
                value={
                  <>
                    {formatQty(totalBuckets)} buckets · {formatQty(volume(totalBuckets) ?? 0)} cu.m
                    {material && (
                      <span className="ml-2 text-xs font-normal text-slate-500">
                        {formatQty(material.bucketCapacity)} cu.m per bucket
                      </span>
                    )}
                  </>
                }
              />
            </div>
          </form>
        )}

        <Card title="Recent loader bucket forms - boulders">
          {error && <Alert tone="error">{error}</Alert>}
          {!entries ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Recent loader bucket forms - boulders"
              rows={entries}
              rowKey={(e) => e.id}
              empty="No forms yet."
              columns={[
                { header: "Date", cell: (e) => e.entry.date, className: "whitespace-nowrap" },
                {
                  header: "LBB#",
                  cell: (e) => (e.entry as LoaderEntry).formNumber ?? "—",
                  className: "font-mono whitespace-nowrap",
                },
                {
                  header: "Material",
                  cell: (e) => {
                    const code = (e.entry as LoaderEntry).materialCode;
                    return masters.materials.get(code)?.name ?? code;
                  },
                },
                {
                  header: "Operator",
                  cell: (e) => {
                    const code = (e.entry as LoaderEntry).operatorCode;
                    return code ? (masters.operators.get(code)?.name ?? code) : "—";
                  },
                },
                { header: "Buckets", numeric: true, cell: (e) => formatQty((e.entry as LoaderEntry).buckets) },
                { header: "Volume (cu.m)", numeric: true, cell: (e) => `−${formatQty(e.entry.quantity)}` },
                {
                  header: "Issues",
                  cell: (e) =>
                    ((e.entry as LoaderEntry).hours ?? [])
                      .filter((h) => h.note)
                      .map((h) => `${slotLabel(h.slot)}: ${h.note}`)
                      .join(" · ") || "—",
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
