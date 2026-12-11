"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { CountInput, FormCode, MeasureChoice, NoteInput, cellNumber, pickMeasure } from "@/components/ledger/CodedForm";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { FormErrors } from "@/components/master/PartyForm";
import { CorrectionActions, EditBanner, useEditMode, useNotify } from "@/components/ledger/Corrections";
import { Computed, EntryForm, SyncBadge } from "@/components/ledger/EntryParts";
import { parseOrThrow, useEntrySubmit } from "@/components/ledger/useEntrySubmit";
import { FormProblems } from "@/components/ledger/useEntrySubmit";
import { Alert, Badge, Button, Card, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { activeOnly, saveEntry, todayInManila, useLedgerEntries, useMasters } from "@/lib/ledger/data";
import {
  AGGREGATE_SLOTS,
  ENTRY_TYPE_LABELS,
  EntryError,
  MEASURES,
  canMeasure,
  toCubicMeters,
  type Measure,
  aggregateFormInput,
  buildAggregateForm,
  blendingInput,
  buildBlending,
  buildTonnesProduction,
  buildWaste,
  tonnesInput,
  wasteInput,
  type BlendingEntry,
  type FieldEntry,
  type LoaderEntry,
  type WasteEntry,
} from "@/lib/ledger/entries";
import { formatQty, toNumber } from "@/lib/master/form";
import type { Material } from "@/lib/master/schemas";
import { useCompanySettings } from "@/lib/billing/data";
import { requestEdit, requestVoid, useCorrections } from "@/lib/corrections/data";
import { bucketsToCubicMeters, cubicMetersToTons, roundQty, tonsToCubicMeters } from "@/lib/units";
import { useOnline } from "@/lib/useOnline";

// Waste first: the IC records the day's waste, then the output % is figured on hauled − waste.
const KINDS = ["waste", "production", "blending"] as const;
type Kind = (typeof KINDS)[number];
type Method = "buckets" | "tonnes";

const KIND_LABELS: Record<Kind, string> = {
  waste: `1. ${ENTRY_TYPE_LABELS.waste}`,
  production: "2. Aggregates (LBA#)",
  blending: `3. ${ENTRY_TYPE_LABELS.blending}`,
};

const KIND_HELP: Record<Kind, string> = {
  production:
    "F-PR-3.4: full buckets of G1, G3/4, G3/8 and S1 loaded each hour, as on the paper form. Each material's total is added to stock. Tonnes from Mobile Automation can be used instead when it's turned on.",
  waste:
    "Encode the day's waste first: waste / fines are not measured, so enter an estimate in cu.m (trued up by survey at month end). The production % is each aggregate ÷ (boulders hauled − waste).",
  blending: "Base course blended by design mix: enter the base course buckets produced; inputs are taken by the mix %.",
};

/** Columns in the order printed on F-PR-3.4: G1, G3/4, G3/8, S1, then any other product. */
function formOrder([code, m]: [string, Material]): number {
  const text = `${code} ${m.name}`.toUpperCase();
  if (/\bG-?1\b/.test(text)) return 0;
  if (/3\/4|-34\b/.test(text)) return 1;
  if (/3\/8|-38\b/.test(text)) return 2;
  if (/\bS-?1\b/.test(text)) return 3;
  return 4;
}

type AggregateRow = { counts: Record<string, string>; note: string };

export default function LoaderFormsPage() {
  const { can, actor } = useCurrentUser();
  const online = useOnline();
  const masters = useMasters();
  const { entries, error } = useLedgerEntries(KINDS, 200, actor);
  const today = todayInManila();
  const [kind, setKind] = useState<Kind>("production");
  const settings = useCompanySettings();
  const mobileAutomation = settings?.mobileAutomationEnabled ?? false;
  const [chosenMethod, setMethod] = useState<Method>("buckets");
  const method: Method = kind === "production" && mobileAutomation ? chosenMethod : "buckets";

  const operators = activeOnly(masters.operators);
  const materials = activeOnly(masters.materials);
  const choices: Record<Exclude<Kind, "blending">, [string, Material][]> = {
    production: materials.filter(([, m]) => m.type === "product" || m.type === "byproduct"),
    waste: materials.filter(([, m]) => m.type === "byproduct"),
  };
  const mixes = activeOnly(masters.mixes);

  const [form, setForm] = useState({
    date: today,
    operatorCode: "",
    equipment: "",
    materialCode: "",
    mixCode: "",
    buckets: "",
    tons: "",
    quantity: "",
    remarks: "",
  });
  const countRef = useRef<HTMLInputElement>(null);
  const aggregates = materials.filter(([, m]) => m.type === "product").sort((a, b) => formOrder(a) - formOrder(b));
  const [lba, setLba] = useState({ formNumber: "", date: today, operatorCode: "", equipment: "", remarks: "" });
  const [rows, setRows] = useState<Record<string, AggregateRow>>({});
  const [lbaProblems, setLbaProblems] = useState<string[]>([]);
  const [lbaNotice, setLbaNotice] = useState<string | null>(null);
  const [lbaChosen, setLbaChosen] = useState<Measure>("buckets");
  // Loader bucket or Mobile Automation is chosen first; the grid shows after.
  const [lbaPicked, setLbaPicked] = useState(false);
  const lbaAllowed = MEASURES.filter((how) => aggregates.some(([, m]) => canMeasure(m, how)));
  const lbaMeasure = pickMeasure(lbaChosen, lbaAllowed);
  const lbaUnit = lbaMeasure === "buckets" ? "buckets" : "t";
  const setCount = (slot: string, code: string) => (value: string) =>
    setRows((r) => {
      const row = r[slot] ?? { counts: {}, note: "" };
      return { ...r, [slot]: { ...row, counts: { ...row.counts, [code]: value } } };
    });
  const setNote = (slot: string) => (value: string) =>
    setRows((r) => ({ ...r, [slot]: { ...(r[slot] ?? { counts: {} }), note: value } }));
  const columnTotal = (code: string) =>
    roundQty(AGGREGATE_SLOTS.reduce((sum, s) => sum + (cellNumber(rows[s.key]?.counts[code]) || 0), 0));
  const rowTotal = (slot: string) =>
    roundQty(aggregates.reduce((sum, [code]) => sum + (cellNumber(rows[slot]?.counts[code]) || 0), 0));
  const set = (field: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [field]: value }));

  const operatorCode = form.operatorCode || (kind === "waste" ? "" : (operators[0]?.[0] ?? ""));
  const list = kind === "blending" ? [] : choices[kind];
  const materialCode = list.some(([code]) => code === form.materialCode) ? form.materialCode : (list[0]?.[0] ?? "");
  const mixCode = form.mixCode || mixes[0]?.[0] || "";

  const lbaOperator = lba.operatorCode || (operators[0]?.[0] ?? "");
  const corrections = useCorrections();
  const edit = useEditMode();
  const notice = useNotify();
  /** Edit mode of the LBA# grid (all entries of one form) vs. the single-entry form. */
  const [editingLba, setEditingLba] = useState(false);
  const cancelEdit = () => {
    if (!edit.editing) return;
    edit.cancel();
    // Clear what the edit filled in, or the old LBA# would stay in the read-only field.
    if (editingLba) {
      setLba((f) => ({ ...f, formNumber: "", remarks: "" }));
      setRows({});
      setLbaPicked(false);
    } else {
      setForm((f) => ({ ...f, buckets: "", tons: "", quantity: "", remarks: "" }));
    }
    setEditingLba(false);
  };

  /** Saved, un-voided entries of one LBA# form. */
  const lbaEntries = (formNumber: string) =>
    (entries ?? []).filter(
      (e) =>
        e.entry.type === "production" &&
        (e.entry as LoaderEntry).formNumber === formNumber &&
        !e.pending &&
        !corrections.voided.has(e.id),
    );

  function startLbaEdit(formNumber: string) {
    const list = lbaEntries(formNumber);
    const first = list[0]?.entry as LoaderEntry | undefined;
    if (!first) return;
    const how: Measure = first.method === "tonnes" ? "tonnes" : "buckets";
    const next: Record<string, AggregateRow> = {};
    for (const { entry } of list) {
      const e = entry as LoaderEntry;
      for (const h of e.hours ?? []) {
        const row = next[h.slot] ?? { counts: {}, note: "" };
        const value = how === "tonnes" ? h.tons : h.buckets;
        if (value !== undefined && value > 0) row.counts[e.materialCode] = String(value);
        if (h.note) row.note = h.note;
        next[h.slot] = row;
      }
    }
    setKind("production");
    setMethod("buckets");
    setLba({
      formNumber,
      date: first.date,
      operatorCode: first.operatorCode,
      equipment: first.equipment ?? "",
      remarks: first.remarks ?? "",
    });
    setLbaChosen(how);
    setLbaPicked(true);
    setRows(next);
    setLbaProblems([]);
    setLbaNotice(null);
    setEditingLba(true);
    edit.start(
      list.map((e) => e.id),
      `LBA# ${formNumber} (${first.date})`,
    );
  }

  function startEntryEdit(id: string, entry: FieldEntry) {
    const e = entry as unknown as Partial<Omit<LoaderEntry, "type">> &
      Partial<Omit<BlendingEntry, "type" | "buckets">> & { date: string; remarks?: string; quantity: number };
    setEditingLba(false);
    setKind(entry.type as Kind);
    if (entry.type === "production") setMethod("tonnes");
    setForm({
      date: e.date,
      operatorCode: e.operatorCode ?? "",
      equipment: e.equipment ?? "",
      materialCode: e.materialCode ?? "",
      mixCode: e.mixCode ?? "",
      buckets: e.buckets != null ? String(e.buckets) : "",
      tons: e.tons != null ? String(e.tons) : "",
      quantity: entry.type === "waste" ? String(e.quantity) : "",
      remarks: e.remarks ?? "",
    });
    edit.start([id], `${ENTRY_TYPE_LABELS[entry.type].toLowerCase()} entry of ${e.date}`);
  }

  async function saveAggregateForm() {
    setLbaProblems([]);
    setLbaNotice(null);
    try {
      const input = parseOrThrow(aggregateFormInput(today), {
        ...lba,
        operatorCode: lbaOperator,
        measure: lbaMeasure,
        hours: AGGREGATE_SLOTS.filter(
          (s) => rows[s.key]?.note?.trim() || Object.values(rows[s.key]?.counts ?? {}).some((v) => v.trim()),
        ).map((s) => ({
          slot: s.key,
          counts: Object.fromEntries(
            aggregates
              .filter(([, m]) => canMeasure(m, lbaMeasure))
              .map(([code]) => [code, cellNumber(rows[s.key]?.counts[code])]),
          ),
          note: rows[s.key]?.note ?? "",
        })),
      });
      const replacing = editingLba && edit.editing ? edit.editing.ids : [];
      const used = (entries ?? []).some(
        (e) =>
          !!input.formNumber &&
          e.entry.type === "production" &&
          (e.entry as LoaderEntry).formNumber === input.formNumber &&
          e.status !== "rejected" &&
          !corrections.voided.has(e.id) &&
          !replacing.includes(e.id),
      );
      if (used) throw new EntryError(`LBA# ${input.formNumber} is already encoded.`);
      const built = buildAggregateForm(input, masters.materials);
      if (replacing.length > 0 && edit.editing) {
        if (!edit.notes.trim()) throw new EntryError("Give the reason for the edit.");
        await requestEdit(replacing, built, edit.editing.label, edit.notes.trim());
      } else {
        for (const entry of built) await saveEntry(actor, entry);
      }
      setLbaNotice(
        `${replacing.length > 0 ? "Edit sent to the Admin for approval" : "Saved"}: LBA# ${input.formNumber || "(automatic)"} — ${built
          .map(
            (e) =>
              `${masters.materials.get(e.materialCode)?.name} ${formatQty(e.method === "tonnes" ? e.tons : e.buckets)} ${lbaUnit} = ${formatQty(e.quantity)} cu.m`,
          )
          .join(", ")}`,
      );
      setRows({});
      setLba((f) => ({ ...f, formNumber: "", remarks: "" }));
      if (replacing.length > 0) cancelEdit();
    } catch (err) {
      if (err instanceof FormProblems) setLbaProblems(err.problems);
      else if (err instanceof EntryError) setLbaProblems([err.message]);
      else setLbaProblems([`Not saved: ${err instanceof Error ? err.message : String(err)}`]);
    }
  }

  const flow = useEntrySubmit(
    () => {
      setForm((f) => ({ ...f, buckets: "", tons: "", quantity: "", remarks: "" }));
      countRef.current?.focus();
    },
    editingLba ? null : edit.target,
  );

  const preview = (() => {
    if (method === "tonnes") {
      const tons = toNumber(form.tons);
      const m = masters.materials.get(materialCode);
      if (!(tons > 0) || !m || m.unitWeight === null) return null;
      return {
        qty: tonsToCubicMeters(tons, m.unitWeight),
        tons,
        detail: `${formatQty(tons)} t ÷ ${formatQty(m.unitWeight)} t/cu.m`,
      };
    }
    const buckets = toNumber(form.buckets);
    if (!(buckets > 0)) return null;
    if (kind === "blending") {
      const mix = masters.mixes.get(mixCode);
      const output = mix && masters.materials.get(mix.outputMaterial);
      if (!mix || !output || output.bucketCapacity === null) return null;
      const qty = bucketsToCubicMeters(buckets, output.bucketCapacity);
      return {
        qty,
        tons: output.unitWeight === null ? null : cubicMetersToTons(qty, output.unitWeight),
        detail: mix.components
          .map(
            (c) =>
              `${masters.materials.get(c.materialCode)?.name ?? c.materialCode} ${formatQty(roundQty((qty * c.percent) / 100))}`,
          )
          .join(" · "),
      };
    }
    const m = masters.materials.get(materialCode);
    if (!m || kind === "waste" || m.bucketCapacity === null) return null;
    const qty = bucketsToCubicMeters(buckets, m.bucketCapacity);
    return {
      qty,
      tons: m.unitWeight === null ? null : cubicMetersToTons(qty, m.unitWeight),
      detail: `${formatQty(m.bucketCapacity)} cu.m per bucket`,
    };
  })();

  if (!can("recordProduction")) return <Alert tone="error">You don&apos;t have access to loader bucket forms.</Alert>;

  function build(): { entry: FieldEntry; summary: string } {
    const operatorName = masters.operators.get(operatorCode)?.name ?? "no operator";
    if (kind === "blending") {
      const input = parseOrThrow(blendingInput(today), {
        ...form,
        operatorCode,
        mixCode,
        buckets: toNumber(form.buckets),
      });
      const entry = buildBlending(input, masters.materials, masters.mixes);
      return {
        entry,
        summary: `blending ${masters.mixes.get(entry.mixCode)?.name}: ${formatQty(entry.quantity)} cu.m base course (${operatorName})`,
      };
    }
    if (kind === "waste") {
      const input = parseOrThrow(wasteInput(today), {
        ...form,
        operatorCode,
        materialCode,
        quantity: toNumber(form.quantity),
      });
      const entry = buildWaste(input, masters.materials);
      return {
        entry,
        summary: `estimated ${formatQty(entry.quantity)} cu.m ${masters.materials.get(entry.materialCode)?.name}`,
      };
    }
    if (method === "tonnes") {
      const input = parseOrThrow(tonnesInput(today), {
        ...form,
        operatorCode,
        materialCode,
        tons: toNumber(form.tons),
      });
      const entry = buildTonnesProduction(input, masters.materials);
      return {
        entry,
        summary: `production ${formatQty(entry.tons)} t (Mobile Automation) = ${formatQty(entry.quantity)} cu.m ${masters.materials.get(entry.materialCode)?.name} (${operatorName})`,
      };
    }
    throw new EntryError("Use the LBA# form for loader buckets.");
  }

  return (
    <>
      <PageHeader
        title="Loader Bucket Form - Aggregates"
        description="Finished aggregates per hour (F-PR-3.4), waste estimates and blending. Boulders loaded into the crusher are on the Loader Bucket Form - Boulders."
        actions={
          <Link className="text-sm text-brand-700 underline" href="/production-summary/">
            Production summary
          </Link>
        }
      />
      <div className="space-y-6">
        {!online && (
          <Alert tone="warning">
            You&apos;re offline. Keep encoding: entries are saved on this computer and sync when the connection returns.
          </Alert>
        )}
        {masters.ready && operators.length === 0 && (
          <Alert tone="warning">Add the loader operators first (Master data → Suppliers, trucks & operators).</Alert>
        )}
        {flow.notice && <Alert tone="success">{flow.notice}</Alert>}
        {notice.view}
        <FormErrors errors={flow.problems} />

        <div role="tablist" aria-label="Form type" className="flex flex-wrap gap-2">
          {KINDS.map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={kind === k}
              onClick={() => {
                if (k !== kind) cancelEdit();
                setKind(k);
              }}
              className={`rounded-full border px-4 py-1.5 text-sm font-medium ${
                kind === k ? "border-brand-800 bg-brand-800 text-white" : "border-slate-300 bg-white hover:bg-slate-50"
              }`}
            >
              {KIND_LABELS[k]}
            </button>
          ))}
        </div>
        <p className="text-sm text-slate-600">{KIND_HELP[kind]}</p>
        {kind === "production" && mobileAutomation && (
          <div role="radiogroup" aria-label="Volume source" className="flex flex-wrap items-center gap-4 text-sm">
            <span className="font-medium text-slate-700">Volume from:</span>
            {(
              [
                ["buckets", "Loader bucket form (LBA#)"],
                ["tonnes", "Mobile Automation (tonnes)"],
              ] as const
            ).map(([value, label]) => (
              <label key={value} className="flex items-center gap-1.5">
                <input type="radio" name="method" checked={method === value} onChange={() => setMethod(value)} />
                {label}
              </label>
            ))}
          </div>
        )}

        {!masters.ready ? (
          <Spinner />
        ) : kind === "production" && method === "buckets" ? (
          <form
            className="space-y-4 rounded-lg border border-slate-200 bg-white p-5"
            onSubmit={(e) => {
              e.preventDefault();
              void saveAggregateForm();
            }}
          >
            {lbaNotice && <Alert tone="success">{lbaNotice}</Alert>}
            <FormErrors errors={lbaProblems} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-medium">
                {editingLba ? "Edit loader bucket form - aggregates" : "New loader bucket form - aggregates"}
              </h2>
              <FormCode code="F-PR-3.4" rev="Rev. 1 10/20/2025" />
            </div>
            {!editingLba &&
              entries &&
              !entries.some(
                (e) => e.entry.type === "waste" && e.entry.date === lba.date && !corrections.voided.has(e.id),
              ) && (
                <Alert tone="warning">
                  No waste is encoded for {lba.date} yet. Encode the waste first (tab 1) so the production % is right.
                </Alert>
              )}
            {editingLba && edit.editing && (
              <EditBanner label={edit.editing.label} notes={edit.notes} onNotes={edit.setNotes} onCancel={cancelEdit} />
            )}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <TextField
                label="LBA#"
                value={lba.formNumber}
                placeholder="Automatic"
                readOnly
                hint={lba.formNumber ? "Kept when the edit is approved" : "Given automatically when saved"}
              />
              <TextField
                label="Date"
                type="date"
                max={today}
                value={lba.date}
                onChange={(e) => setLba((f) => ({ ...f, date: e.target.value }))}
                hint="The day the 8:00am shift started"
                required
              />
              <SelectField
                label="Operator"
                value={lbaOperator}
                onChange={(e) => setLba((f) => ({ ...f, operatorCode: e.target.value }))}
              >
                {operators.map(([code, o]) => (
                  <option key={code} value={code}>
                    {o.name}
                  </option>
                ))}
              </SelectField>
              <TextField
                label="Loader / equipment no."
                value={lba.equipment}
                onChange={(e) => setLba((f) => ({ ...f, equipment: e.target.value }))}
                hint="Optional"
                maxLength={30}
              />
            </div>
            {aggregates.length === 0 ? (
              <Alert tone="warning">Add the aggregates (G1, G3/4, G3/8, S1) first in Master data → Materials.</Alert>
            ) : (
              <>
                <MeasureChoice
                  name="lba-measure"
                  value={lbaPicked ? lbaMeasure : null}
                  allowed={lbaAllowed}
                  onChange={(how) => {
                    setLbaChosen(how);
                    setLbaPicked(true);
                  }}
                />
                {lbaPicked && (
                  <div className="overflow-x-auto rounded-md border border-slate-200">
                    <table className="w-full text-sm">
                      <caption className="sr-only">
                        {lbaMeasure === "buckets" ? "Full buckets" : "Tonnes"} per hour
                      </caption>
                      <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="px-3 py-2 text-left">Time</th>
                          {aggregates.map(([code, m]) => (
                            <th key={code} className="px-2 py-2 text-right">
                              {m.name}
                              {!canMeasure(m, lbaMeasure) && (
                                <div className="font-normal text-slate-400">
                                  no {lbaMeasure === "buckets" ? "bucket capacity" : "unit weight"}
                                </div>
                              )}
                            </th>
                          ))}
                          <th className="px-3 py-2 text-right">Total</th>
                          <th className="px-3 py-2 text-left">Remarks</th>
                        </tr>
                      </thead>
                      <tbody>
                        {AGGREGATE_SLOTS.map((s) => (
                          <tr key={s.key} className="border-t border-slate-100">
                            <td className="px-3 py-1 whitespace-nowrap text-slate-700">{s.label}</td>
                            {aggregates.map(([code, m]) => (
                              <td key={code} className="px-2 py-1 text-right">
                                <CountInput
                                  label={`${m.name} ${s.label}`}
                                  value={rows[s.key]?.counts[code] ?? ""}
                                  onChange={setCount(s.key, code)}
                                  disabled={!canMeasure(m, lbaMeasure)}
                                />
                              </td>
                            ))}
                            <td className="px-3 py-1 text-right text-slate-600 tabular-nums">
                              {rowTotal(s.key) > 0 ? formatQty(rowTotal(s.key)) : ""}
                            </td>
                            <td className="px-3 py-1">
                              <NoteInput
                                label={`Remarks ${s.label}`}
                                value={rows[s.key]?.note ?? ""}
                                onChange={setNote(s.key)}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-medium tabular-nums">
                        <tr>
                          <td className="px-3 py-2">{lbaMeasure === "buckets" ? "Total bucket" : "Total tonnes"}</td>
                          {aggregates.map(([code]) => (
                            <td key={code} className="px-2 py-2 text-right">
                              {formatQty(columnTotal(code))}
                            </td>
                          ))}
                          <td colSpan={2} />
                        </tr>
                        <tr>
                          <td className="px-3 py-2">Cu.m.</td>
                          {aggregates.map(([code, m]) => (
                            <td key={code} className="px-2 py-2 text-right">
                              {canMeasure(m, lbaMeasure)
                                ? formatQty(toCubicMeters(columnTotal(code), lbaMeasure, m))
                                : "—"}
                            </td>
                          ))}
                          <td colSpan={2} />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </>
            )}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <TextField
                label="Remarks"
                value={lba.remarks}
                onChange={(e) => setLba((f) => ({ ...f, remarks: e.target.value }))}
                className="sm:col-span-2"
                maxLength={200}
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={!lbaPicked}>
                {editingLba ? "Send edit for approval" : "Save form"}
              </Button>
              <span className="text-xs text-slate-500">
                One entry is saved per material · to change a saved form, use Edit or Void below
              </span>
            </div>
          </form>
        ) : (
          <EntryForm
            title={`${edit.editing && !editingLba ? "Edit" : "New"} ${ENTRY_TYPE_LABELS[kind].toLowerCase()} entry`}
            editing={!!edit.editing && !editingLba}
            banner={
              edit.editing &&
              !editingLba && (
                <EditBanner
                  label={edit.editing.label}
                  notes={edit.notes}
                  onNotes={edit.setNotes}
                  onCancel={cancelEdit}
                />
              )
            }
            onSubmit={() => flow.submit(build)}
            footer={
              preview && (
                <Computed
                  label={kind === "blending" ? "Base course produced · inputs taken (cu.m)" : "Converted volume"}
                  value={
                    <>
                      {formatQty(preview.qty)} cu.m{preview.tons !== null && <> · {formatQty(preview.tons)} t</>}
                      <span className="ml-2 text-xs font-normal text-slate-500">{preview.detail}</span>
                    </>
                  }
                />
              )
            }
          >
            <TextField
              label={kind === "production" ? "Date produced" : "Date"}
              type="date"
              max={today}
              value={form.date}
              onChange={(e) => set("date")(e.target.value)}
              required
            />
            <SelectField
              label={kind === "waste" ? "Operator (optional)" : "Operator"}
              value={operatorCode}
              onChange={(e) => set("operatorCode")(e.target.value)}
            >
              {kind === "waste" && <option value="">—</option>}
              {operators.map(([code, o]) => (
                <option key={code} value={code}>
                  {o.name}
                </option>
              ))}
            </SelectField>
            {kind !== "waste" && (
              <TextField
                label="Loader / equipment no."
                value={form.equipment}
                onChange={(e) => set("equipment")(e.target.value)}
                hint="Optional"
              />
            )}
            {kind === "blending" ? (
              <SelectField label="Design mix" value={mixCode} onChange={(e) => set("mixCode")(e.target.value)}>
                {mixes.map(([code, mix]) => (
                  <option key={code} value={code}>
                    {mix.name} ({mix.components.map((c) => `${c.percent}%`).join("/")})
                  </option>
                ))}
              </SelectField>
            ) : (
              <SelectField label="Material" value={materialCode} onChange={(e) => set("materialCode")(e.target.value)}>
                {list.map(([code, m]) => (
                  <option key={code} value={code}>
                    {m.name}
                  </option>
                ))}
              </SelectField>
            )}
            {method === "tonnes" ? (
              <TextField
                ref={countRef}
                label="Tonnes (Mobile Automation)"
                inputMode="decimal"
                value={form.tons}
                onChange={(e) => set("tons")(e.target.value)}
                required
              />
            ) : kind === "waste" ? (
              <TextField
                ref={countRef}
                label="Estimated quantity (cu.m)"
                inputMode="decimal"
                value={form.quantity}
                onChange={(e) => set("quantity")(e.target.value)}
                required
              />
            ) : (
              <TextField
                ref={countRef}
                label={kind === "blending" ? "Base course buckets produced" : "Number of buckets"}
                inputMode="decimal"
                value={form.buckets}
                onChange={(e) => set("buckets")(e.target.value)}
                required
              />
            )}
            <TextField
              label="Remarks"
              value={form.remarks}
              onChange={(e) => set("remarks")(e.target.value)}
              className="sm:col-span-2"
            />
          </EntryForm>
        )}

        <Card title="Recent loader bucket forms">
          {error && <Alert tone="error">{error}</Alert>}
          {!entries ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Recent loader bucket forms"
              rows={entries}
              rowKey={(e) => e.id}
              empty="No loader entries yet."
              columns={[
                { header: "Date", cell: (e) => e.entry.date, className: "whitespace-nowrap" },
                {
                  header: "LBA#",
                  cell: (e) => (e.entry as LoaderEntry).formNumber ?? "—",
                  className: "font-mono whitespace-nowrap",
                },
                {
                  header: "Type",
                  cell: (e) => (
                    <Badge tone={e.entry.type === "waste" ? "sky" : "slate"}>{ENTRY_TYPE_LABELS[e.entry.type]}</Badge>
                  ),
                },
                {
                  header: "Operator",
                  cell: (e) => {
                    const entry = e.entry as LoaderEntry | WasteEntry | BlendingEntry;
                    const name = entry.operatorCode
                      ? (masters.operators.get(entry.operatorCode)?.name ?? entry.operatorCode)
                      : "—";
                    const equipment = "equipment" in entry && entry.equipment ? ` · ${entry.equipment}` : "";
                    return `${name}${equipment}`;
                  },
                },
                {
                  header: "Material",
                  cell: (e) => {
                    if (e.entry.type === "blending") {
                      const b = e.entry as BlendingEntry;
                      return (
                        <>
                          <div>{masters.mixes.get(b.mixCode)?.name ?? b.mixCode}</div>
                          <div className="text-xs text-slate-500">
                            {b.components
                              .map(
                                (c) =>
                                  `${masters.materials.get(c.materialCode)?.name ?? c.materialCode} −${formatQty(c.quantity)}`,
                              )
                              .join(" · ")}
                          </div>
                        </>
                      );
                    }
                    const code = (e.entry as LoaderEntry | WasteEntry).materialCode;
                    return masters.materials.get(code)?.name ?? code;
                  },
                },
                {
                  header: "Buckets / tonnes",
                  numeric: true,
                  cell: (e) => {
                    const entry = e.entry as LoaderEntry;
                    if (entry.method === "tonnes") return `${formatQty(entry.tons)} t`;
                    return "buckets" in entry && entry.buckets !== null ? formatQty(entry.buckets) : "—";
                  },
                },
                {
                  header: "Qty (cu.m)",
                  numeric: true,
                  cell: (e) => `${e.entry.type === "feed" ? "−" : "+"}${formatQty(e.entry.quantity)}`,
                },
                { header: "Entered by", cell: (e) => e.entry.createdByName },
                {
                  header: "Status",
                  cell: (e) => {
                    const entry = e.entry as LoaderEntry;
                    const form = e.entry.type === "production" ? entry.formNumber : undefined;
                    const ids = form && !e.pending ? lbaEntries(form).map((x) => x.id) : [e.id];
                    const summary = form
                      ? `LBA# ${form} (${e.entry.date})`
                      : `${ENTRY_TYPE_LABELS[e.entry.type].toLowerCase()} entry of ${e.entry.date}`;
                    const editable = form
                      ? true
                      : e.entry.type !== "production" || (entry.method === "tonnes" && mobileAutomation);
                    return (
                      <span className="flex flex-wrap items-center gap-1">
                        <SyncBadge status={e.status} error={e.error} id={e.id} />
                        <CorrectionActions
                          ids={ids.length > 0 ? ids : [e.id]}
                          summary={summary}
                          corrections={corrections}
                          saved={!e.pending}
                          onEdit={
                            editable ? () => (form ? startLbaEdit(form) : startEntryEdit(e.id, e.entry)) : undefined
                          }
                          onVoid={(notes) => requestVoid(ids.length > 0 ? ids : [e.id], summary, notes)}
                          notify={notice.notify}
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
    </>
  );
}
