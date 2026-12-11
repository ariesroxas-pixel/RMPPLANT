"use client";

import Link from "next/link";
import { useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { FormErrors } from "@/components/master/PartyForm";
import { FormCode } from "@/components/ledger/CodedForm";
import { usePrintSheet } from "@/components/print/usePrintSheet";
import { WithdrawalSlipSheet } from "@/components/print/WithdrawalSlipSheet";
import {
  EMPTY_VOLUME,
  VolumeFields,
  volumeFormOf,
  volumeInput,
  withTruckBody,
  type VolumeForm,
} from "@/components/ledger/VolumeFields";
import { CorrectionActions, EditBanner, useEditMode, useNotify } from "@/components/ledger/Corrections";
import { Computed, SyncBadge } from "@/components/ledger/EntryParts";
import { FormProblems, parseOrThrow } from "@/components/ledger/useEntrySubmit";
import { Alert, Button, Card, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { requestEdit, requestVoid, useCorrections } from "@/lib/corrections/data";
import { DOC_TYPE_LABELS, useRequisitionProgress, type DocType } from "@/lib/issuance/data";
import { saveEntry, todayInManila, useLedgerEntries, useMasters } from "@/lib/ledger/data";
import {
  EntryError,
  buildWithdrawalSlip,
  describeVolume,
  normalizeDocNumber,
  slipMeasure,
  volumeOf,
  withdrawalSlipInput,
  type IssuanceEntry,
} from "@/lib/ledger/entries";
import { formatQty } from "@/lib/master/form";
import { cubicMetersToTons, roundQty } from "@/lib/units";
import { friendlyError } from "@/lib/format";
import { useOnline } from "@/lib/useOnline";

const EMPTY = {
  slipNumber: "",
  addressProject: "",
  driver: "",
  helper: "",
  plateNumber: "",
  checkedBy: "",
  approvedBy: "",
  receivedBy: "",
  remarks: "",
};

/**
 * F-IM-2.1b Withdrawal Slip (Aggregates): always against an encoded RS (plants) or PO (project
 * sites). One slip = one material; measured by L × W × H or the weighbridge, out of stock in cu.m.
 */
export default function WithdrawalsPage() {
  const { can, actor } = useCurrentUser();
  const online = useOnline();
  const masters = useMasters();
  const { progress, error: progressError } = useRequisitionProgress();
  const { entries, error } = useLedgerEntries(["issuance"], 200, actor);
  const today = todayInManila();

  const [docType, setDocType] = useState<DocType>("RS");
  const [docNumber, setDocNumber] = useState("");
  const [date, setDate] = useState(today);
  const [form, setForm] = useState(EMPTY);
  const [lineChoice, setLineChoice] = useState<number | null>(null);
  const [volume, setVolume] = useState<VolumeForm>(EMPTY_VOLUME);
  const [problems, setProblems] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const set = (field: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [field]: value }));
  const corrections = useCorrections();
  const edit = useEditMode();
  const corrNotice = useNotify();
  const [original, setOriginal] = useState<IssuanceEntry | null>(null);
  const slip = usePrintSheet<IssuanceEntry>();
  const cancelEdit = () => {
    edit.cancel();
    setOriginal(null);
    // The edited slip's number would otherwise stay in the read-only field.
    setForm(EMPTY);
    setVolume(EMPTY_VOLUME);
    setLineChoice(null);
    setDocNumber("");
    setDate(today);
  };

  function startEdit(id: string, w: IssuanceEntry) {
    setDocType(w.docType);
    setDocNumber(w.docNumber);
    setDate(w.date);
    setLineChoice(w.lineIndex);
    setVolume(volumeFormOf(w));
    setForm({
      slipNumber: w.slipNumber ?? "",
      addressProject: w.addressProject ?? "",
      driver: w.driver ?? "",
      helper: w.helper ?? "",
      plateNumber: w.plateNumber ?? "",
      checkedBy: w.checkedBy ?? "",
      approvedBy: w.approvedBy ?? "",
      receivedBy: w.receivedBy ?? "",
      remarks: w.remarks ?? "",
    });
    setOriginal(w);
    setProblems([]);
    setNotice(null);
    edit.start([id], `WS No. ${w.slipNumber || "(none)"} (${w.date})`);
  }

  const typed = normalizeDocNumber(docNumber);
  const found = typed
    ? (progress ?? []).find((p) => p.requisition.docType === docType && p.requisition.docNumber === typed)
    : undefined;
  const open = (progress ?? []).filter((p) => p.requisition.docType === docType && p.requisition.status === "open");
  const materialName = (code: string) => masters.materials.get(code)?.name ?? code;
  const unitName = (code: string) => masters.requestingUnits.get(code)?.name ?? code;

  // While editing, the slip being replaced gives its quantity back to its RS/PO line.
  const lines = (found?.lines ?? []).map((l) =>
    original && original.requisitionId === found?.requisition.id && original.lineIndex === l.index
      ? { ...l, remaining: roundQty(l.remaining + original.issuedQty) }
      : l,
  );
  const openLines = lines.filter((l) => l.remaining > 0);
  const line =
    lines.find((l) => l.index === lineChoice && l.remaining > 0) ?? (openLines.length === 1 ? openLines[0] : undefined);
  const material = line ? masters.materials.get(line.materialCode) : undefined;
  const cubicMeters = volumeOf(volumeInput(volume), material)?.quantity ?? null;
  const net = volumeOf(volumeInput(volume), material)?.fields.netWeight;
  const offBalance =
    cubicMeters === null || !line || !material
      ? null
      : line.unit !== "ton"
        ? `${formatQty(cubicMeters)} cu.m`
        : net !== undefined
          ? `${formatQty(net)} ton`
          : material.unitWeight !== null
            ? `${formatQty(cubicMetersToTons(cubicMeters, material.unitWeight))} ton`
            : null;
  // The truck plates in master data, for Body# / Plate#.
  const plates = [...masters.trucks.values()].map((t) => t.plateNumber).sort();

  if (!can("recordIssuance")) return <Alert tone="error">You don&apos;t have access to withdrawals.</Alert>;

  async function submit() {
    setProblems([]);
    setNotice(null);
    try {
      if (!found)
        throw new EntryError(`${docType}# ${typed || "?"} isn't encoded yet. Encode it in RS / PO entry first.`);
      if (!line) throw new EntryError("Choose the material on the slip.");
      const input = parseOrThrow(withdrawalSlipInput(today), {
        ...form,
        date,
        addressProject: form.addressProject || found.requisition.project,
        ...volumeInput(volume),
      });
      const used = (entries ?? []).some(
        (e) =>
          !!input.slipNumber &&
          (e.entry as IssuanceEntry).slipNumber === input.slipNumber &&
          e.status !== "rejected" &&
          !corrections.voided.has(e.id) &&
          !edit.editing?.ids.includes(e.id),
      );
      if (used) throw new EntryError(`WS No. ${input.slipNumber} is already encoded.`);
      const entry = buildWithdrawalSlip(input, found.requisition, line.index, line.remaining, masters.materials);
      const editing = edit.editing;
      if (editing) {
        if (!edit.notes.trim()) throw new EntryError("Give the reason for the edit.");
        await requestEdit(editing.ids, [entry], editing.label, edit.notes.trim());
        cancelEdit();
      } else {
        await saveEntry(actor, entry);
      }
      setNotice(
        `${editing ? "Edit sent to the Admin for approval" : "Saved"}: WS No. ${entry.slipNumber || "(automatic)"} — ${describeVolume(entry)} = ${formatQty(entry.quantity)} cu.m ${materialName(entry.materialCode)} for ${found.requisition.docType}# ${found.requisition.docNumber}`,
      );
      setForm(EMPTY);
      setVolume((v) => ({ ...EMPTY_VOLUME, volumeMethod: v.volumeMethod }));
      setLineChoice(null);
    } catch (err) {
      if (err instanceof FormProblems) setProblems(err.problems);
      else if (err instanceof EntryError) setProblems([err.message]);
      else setProblems([`Not saved: ${friendlyError(err)}`]);
    }
  }

  return (
    <>
      <div className={slip.screenClass}>
        <PageHeader
          title="Withdrawal Slip"
          description="Aggregates withdrawn against an RS (plants) or PO (project sites), as on the paper withdrawal slip. Measured by L × W × H of the truck body or by the weighbridge (net weight ÷ unit weight). The WS No. is given automatically."
        />
        <div className="space-y-6">
          {!online && (
            <Alert tone="warning">
              You&apos;re offline. Keep encoding: slips are saved on this computer and sync when the connection returns.
            </Alert>
          )}
          {(progressError || error) && <Alert tone="error">{progressError ?? error}</Alert>}
          {notice && <Alert tone="success">{notice}</Alert>}
          {corrNotice.view}
          <FormErrors errors={problems} />

          {!masters.ready || !progress ? (
            <Spinner />
          ) : (
            <form
              className="space-y-5 rounded-lg border border-slate-200 bg-white p-5"
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-medium">
                  {edit.editing ? "Edit withdrawal slip (aggregates)" : "New withdrawal slip (aggregates)"}
                </h2>
                <FormCode code="F-IM-2.1b" rev="Rev. 0 11/04/2024" />
              </div>
              {edit.editing && (
                <EditBanner
                  label={edit.editing.label}
                  notes={edit.notes}
                  onNotes={edit.setNotes}
                  onCancel={cancelEdit}
                />
              )}

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <TextField
                  label="WS No."
                  value={form.slipNumber}
                  placeholder="Automatic"
                  readOnly
                  hint={form.slipNumber ? "Kept when the edit is approved" : "Given automatically when saved"}
                />
                <TextField
                  label="Date"
                  type="date"
                  max={today}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  required
                />
                <SelectField
                  label="PO / RS"
                  value={docType}
                  onChange={(e) => {
                    setDocType(e.target.value as DocType);
                    setLineChoice(null);
                  }}
                >
                  {(["RS", "PO"] as const).map((t) => (
                    <option key={t} value={t}>
                      {DOC_TYPE_LABELS[t]}
                    </option>
                  ))}
                </SelectField>
                <TextField
                  label={`${docType}#`}
                  value={docNumber}
                  onChange={(e) => {
                    setDocNumber(e.target.value.toUpperCase());
                    setLineChoice(null);
                  }}
                  list="open-requisitions"
                  autoComplete="off"
                  hint="Must be encoded in RS / PO entry"
                  required
                />
                <datalist id="open-requisitions">
                  {open.map((p) => (
                    <option key={p.requisition.id} value={p.requisition.docNumber}>
                      {unitName(p.requisition.unitCode)}
                    </option>
                  ))}
                </datalist>
              </div>

              {typed && !found && (
                <Alert tone="warning">
                  {docType}# {typed} isn&apos;t encoded yet. Check the number, or encode it in{" "}
                  <Link className="underline" href="/requisitions/">
                    RS / PO entry
                  </Link>
                  .
                </Alert>
              )}
              {found && found.requisition.status !== "open" && (
                <Alert tone="warning">
                  {found.requisition.docType}# {found.requisition.docNumber} is {found.requisition.status}.
                </Alert>
              )}

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="text-sm">
                  <div className="mb-1 font-medium text-slate-700">Customer</div>
                  <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2">
                    {found ? (
                      unitName(found.requisition.unitCode)
                    ) : (
                      <span className="text-slate-400">From the RS/PO</span>
                    )}
                  </div>
                </div>
                <TextField
                  label="Address / Project"
                  value={form.addressProject}
                  placeholder={found?.requisition.project || ""}
                  hint={found?.requisition.project ? "From the RS/PO; type to change" : undefined}
                  onChange={(e) => set("addressProject")(e.target.value)}
                  className="sm:col-span-1 lg:col-span-3"
                  maxLength={150}
                />
                <TextField
                  label="Driver"
                  value={form.driver}
                  onChange={(e) => set("driver")(e.target.value)}
                  maxLength={100}
                />
                <TextField
                  label="Helper"
                  value={form.helper}
                  onChange={(e) => set("helper")(e.target.value)}
                  maxLength={100}
                />
                <TextField
                  label="Body# / Plate#"
                  value={form.plateNumber}
                  onChange={(e) => {
                    const plate = e.target.value.toUpperCase();
                    set("plateNumber")(plate);
                    setVolume((v) => withTruckBody(v, masters.trucks, form.plateNumber, plate));
                  }}
                  list="ws-plates"
                  autoComplete="off"
                  maxLength={20}
                />
                <datalist id="ws-plates">
                  {plates.map((p) => (
                    <option key={p} value={p} />
                  ))}
                </datalist>
              </div>

              <div className="grid gap-5 rounded-md border border-slate-300 p-4">
                <fieldset>
                  <legend className="mb-2 text-sm font-medium text-slate-700">Materials</legend>
                  {!found ? (
                    <p className="text-sm text-slate-500">Type the RS/PO# to show its materials.</p>
                  ) : (
                    <div className="space-y-2">
                      {lines.map((l) => (
                        <label
                          key={l.index}
                          className={`flex items-center gap-2 text-sm ${l.remaining > 0 ? "" : "text-slate-400"}`}
                        >
                          <input
                            type="radio"
                            name="material"
                            disabled={l.remaining <= 0}
                            checked={line?.index === l.index}
                            onChange={() => setLineChoice(l.index)}
                          />
                          <span className="font-medium">{materialName(l.materialCode)}</span>
                          {l.description && <span className="text-slate-500">· {l.description}</span>}
                          <span className="ml-auto text-xs text-slate-500 tabular-nums">
                            {l.remaining > 0
                              ? `${formatQty(l.remaining)} of ${formatQty(l.quantity)} ${l.unit} left`
                              : "fully issued"}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </fieldset>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <VolumeFields
                    name="ws-volume"
                    value={volume}
                    onChange={setVolume}
                    material={material}
                    plateNumber={form.plateNumber}
                    trucks={masters.trucks}
                    recordedQuantity={original && !original.volumeMethod ? original.quantity : null}
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <TextField
                  label="Checked & measured by"
                  value={form.checkedBy}
                  onChange={(e) => set("checkedBy")(e.target.value)}
                  maxLength={100}
                />
                <TextField
                  label="Approved by"
                  value={form.approvedBy}
                  onChange={(e) => set("approvedBy")(e.target.value)}
                  maxLength={100}
                />
                <TextField
                  label="Received by"
                  value={form.receivedBy}
                  onChange={(e) => set("receivedBy")(e.target.value)}
                  maxLength={100}
                />
                <TextField
                  label="Remarks"
                  value={form.remarks}
                  onChange={(e) => set("remarks")(e.target.value)}
                  maxLength={200}
                />
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" disabled={!found || found.requisition.status !== "open"}>
                  {edit.editing ? "Send edit for approval" : "Save withdrawal slip"}
                </Button>
                {cubicMeters !== null && material && line && (
                  <Computed
                    label="Taken out of stock"
                    value={
                      <>
                        {volume.volumeMethod === "measure"
                          ? "L × W × H"
                          : `${formatQty(net)} t ÷ ${formatQty(material.unitWeight)} t/cu.m`}{" "}
                        = {formatQty(cubicMeters)} cu.m
                        {offBalance && (
                          <span className="ml-2 text-xs font-normal text-slate-500">
                            {offBalance} off the {found?.requisition.docType}
                          </span>
                        )}
                      </>
                    }
                  />
                )}
              </div>
            </form>
          )}

          <Card title="Recent withdrawal slips">
            {!entries ? (
              <Spinner />
            ) : (
              <DataTable
                caption="Recent withdrawal slips"
                rows={entries}
                rowKey={(e) => e.id}
                empty="No withdrawals yet."
                columns={[
                  {
                    header: "WS No.",
                    cell: (e) => (e.entry as IssuanceEntry).slipNumber || "—",
                    className: "font-mono whitespace-nowrap",
                  },
                  { header: "Date", cell: (e) => e.entry.date, className: "whitespace-nowrap" },
                  {
                    header: "RS/PO #",
                    cell: (e) => {
                      const w = e.entry as IssuanceEntry;
                      return `${w.docType}# ${w.docNumber}`;
                    },
                    className: "font-mono whitespace-nowrap",
                  },
                  { header: "Customer", cell: (e) => unitName((e.entry as IssuanceEntry).unitCode) },
                  { header: "Material", cell: (e) => materialName((e.entry as IssuanceEntry).materialCode) },
                  {
                    header: "Qty / Vol",
                    className: "whitespace-nowrap text-xs",
                    cell: (e) => slipMeasure(e.entry as IssuanceEntry),
                  },
                  { header: "Stock out (cu.m)", numeric: true, cell: (e) => `−${formatQty(e.entry.quantity)}` },
                  { header: "Body# / Plate#", cell: (e) => (e.entry as IssuanceEntry).plateNumber },
                  { header: "Driver", cell: (e) => (e.entry as IssuanceEntry).driver ?? "" },
                  { header: "Received by", cell: (e) => (e.entry as IssuanceEntry).receivedBy },
                  { header: "Entered by", cell: (e) => e.entry.createdByName },
                  {
                    header: "Status",
                    cell: (e) => {
                      const w = e.entry as IssuanceEntry;
                      const summary = `WS No. ${w.slipNumber || "(none)"} (${w.date})`;
                      return (
                        <span className="flex flex-wrap items-center gap-1">
                          <SyncBadge status={e.status} error={e.error} id={e.id} />
                          {!e.pending && (
                            <Button variant="secondary" onClick={() => slip.print(w)}>
                              Print<span className="sr-only"> {summary}</span>
                            </Button>
                          )}
                          <CorrectionActions
                            ids={[e.id]}
                            summary={summary}
                            corrections={corrections}
                            saved={!e.pending}
                            onEdit={() => startEdit(e.id, w)}
                            onVoid={(notes) => requestVoid([e.id], summary, notes)}
                            notify={corrNotice.notify}
                          />
                        </span>
                      );
                    },
                  },
                ]}
              />
            )}
          </Card>
        </div>
      </div>
      {slip.doc && (
        <WithdrawalSlipSheet
          entry={slip.doc}
          customer={unitName(slip.doc.unitCode)}
          materialName={materialName(slip.doc.materialCode)}
        />
      )}
    </>
  );
}
