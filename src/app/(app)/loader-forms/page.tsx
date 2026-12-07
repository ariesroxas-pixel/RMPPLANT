"use client";

import { useRef, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { FormErrors } from "@/components/master/PartyForm";
import { Computed, EntryForm, SyncBadge } from "@/components/ledger/EntryParts";
import { parseOrThrow, useEntrySubmit } from "@/components/ledger/useEntrySubmit";
import { Alert, Badge, Card, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { activeOnly, todayInManila, useLedgerEntries, useMasters } from "@/lib/ledger/data";
import {
  ENTRY_TYPE_LABELS,
  LOADER_FORM_TYPES,
  blendingInput,
  buildBlending,
  buildLoaderEntry,
  buildWaste,
  loaderInput,
  wasteInput,
  type BlendingEntry,
  type FieldEntry,
  type LoaderEntry,
  type WasteEntry,
} from "@/lib/ledger/entries";
import { formatQty, toNumber } from "@/lib/master/form";
import type { Material } from "@/lib/master/schemas";
import { bucketsToCubicMeters, cubicMetersToTons, roundQty } from "@/lib/units";
import { useOnline } from "@/lib/useOnline";

type Kind = (typeof LOADER_FORM_TYPES)[number];

const KIND_HELP: Record<Kind, string> = {
  feed: "Boulders or RCA fed into the crusher, counted in loader buckets.",
  production: "Crushed product loaded to the stockpile, counted in loader buckets.",
  waste: "Waste / fines are not measured: enter an estimate in cu.m. It is trued up by survey at month end.",
  blending: "Base course blended by design mix: enter the base course buckets produced; inputs are taken by the mix %.",
};

export default function LoaderFormsPage() {
  const { can, actor } = useCurrentUser();
  const online = useOnline();
  const masters = useMasters();
  const { entries, error } = useLedgerEntries(LOADER_FORM_TYPES, 200, actor);
  const today = todayInManila();
  const [kind, setKind] = useState<Kind>("feed");

  const operators = activeOnly(masters.operators);
  const materials = activeOnly(masters.materials);
  const choices: Record<Exclude<Kind, "blending">, [string, Material][]> = {
    feed: materials.filter(([, m]) => m.type === "raw"),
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
    quantity: "",
    remarks: "",
  });
  const countRef = useRef<HTMLInputElement>(null);
  const set = (field: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [field]: value }));

  const operatorCode = form.operatorCode || (kind === "waste" ? "" : (operators[0]?.[0] ?? ""));
  const list = kind === "blending" ? [] : choices[kind];
  const materialCode = list.some(([code]) => code === form.materialCode) ? form.materialCode : (list[0]?.[0] ?? "");
  const mixCode = form.mixCode || mixes[0]?.[0] || "";

  const flow = useEntrySubmit(() => {
    setForm((f) => ({ ...f, buckets: "", quantity: "", remarks: "" }));
    countRef.current?.focus();
  });

  const preview = (() => {
    const buckets = toNumber(form.buckets);
    if (!(buckets > 0)) return null;
    if (kind === "blending") {
      const mix = masters.mixes.get(mixCode);
      const output = mix && masters.materials.get(mix.outputMaterial);
      if (!mix || !output) return null;
      const qty = bucketsToCubicMeters(buckets, output.bucketCapacity);
      return {
        qty,
        tons: cubicMetersToTons(qty, output.unitWeight),
        detail: mix.components
          .map(
            (c) =>
              `${masters.materials.get(c.materialCode)?.name ?? c.materialCode} ${formatQty(roundQty((qty * c.percent) / 100))}`,
          )
          .join(" · "),
      };
    }
    const m = masters.materials.get(materialCode);
    if (!m || kind === "waste") return null;
    const qty = bucketsToCubicMeters(buckets, m.bucketCapacity);
    return {
      qty,
      tons: cubicMetersToTons(qty, m.unitWeight),
      detail: `${formatQty(m.bucketCapacity)} cu.m per bucket`,
    };
  })();

  if (!can("recordLoaderForms")) return <Alert tone="error">You don&apos;t have access to loader bucket forms.</Alert>;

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
    const input = parseOrThrow(loaderInput(today), {
      ...form,
      operatorCode,
      materialCode,
      buckets: toNumber(form.buckets),
    });
    const entry = buildLoaderEntry(kind, input, masters.materials);
    return {
      entry,
      summary: `${ENTRY_TYPE_LABELS[kind].toLowerCase()} ${formatQty(entry.buckets)} buckets = ${formatQty(entry.quantity)} cu.m ${masters.materials.get(entry.materialCode)?.name} (${operatorName})`,
    };
  }

  return (
    <>
      <PageHeader
        title="Loader bucket forms"
        description="Encode the operators' loader bucket forms: crusher feed, production, waste estimates and blending."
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
        <FormErrors errors={flow.problems} />

        <div role="tablist" aria-label="Form type" className="flex flex-wrap gap-2">
          {LOADER_FORM_TYPES.map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={kind === k}
              onClick={() => setKind(k)}
              className={`rounded-full border px-4 py-1.5 text-sm font-medium ${
                kind === k ? "border-slate-800 bg-slate-800 text-white" : "border-slate-300 bg-white hover:bg-slate-50"
              }`}
            >
              {ENTRY_TYPE_LABELS[k]}
            </button>
          ))}
        </div>
        <p className="text-sm text-slate-600">{KIND_HELP[kind]}</p>

        {!masters.ready ? (
          <Spinner />
        ) : (
          <EntryForm
            title={`New ${ENTRY_TYPE_LABELS[kind].toLowerCase()} entry`}
            onSubmit={() => flow.submit(build)}
            footer={
              preview && (
                <Computed
                  label={kind === "blending" ? "Base course produced · inputs taken (cu.m)" : "Quantity"}
                  value={
                    <>
                      {formatQty(preview.qty)} cu.m · {formatQty(preview.tons)} t
                      <span className="ml-2 text-xs font-normal text-slate-500">{preview.detail}</span>
                    </>
                  }
                />
              )
            }
          >
            <TextField
              label="Date"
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
            {kind === "waste" ? (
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
                label={kind === "blending" ? "Base course buckets produced" : "No. of buckets"}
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

        <Card title="Recent loader entries">
          {error && <Alert tone="error">{error}</Alert>}
          {!entries ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Recent loader entries"
              rows={entries}
              rowKey={(e) => e.id}
              empty="No loader entries yet."
              columns={[
                { header: "Date", cell: (e) => e.entry.date, className: "whitespace-nowrap" },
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
                  header: "Buckets",
                  numeric: true,
                  cell: (e) => ("buckets" in e.entry ? formatQty(e.entry.buckets) : "—"),
                },
                {
                  header: "Qty (cu.m)",
                  numeric: true,
                  cell: (e) => `${e.entry.type === "feed" ? "−" : "+"}${formatQty(e.entry.quantity)}`,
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
