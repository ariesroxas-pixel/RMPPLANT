"use client";

import { useState, type FormEvent } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { Alert, Button, Checkbox, SelectField, TextField } from "@/components/ui";
import { saveThen, saveMaterial } from "@/lib/master/data";
import { numberText, toNumber, validateForm } from "@/lib/master/form";
import {
  MATERIAL_TYPES,
  MATERIAL_TYPE_LABELS,
  MUR_REPORTS,
  MUR_REPORT_LABELS,
  materialSchema,
  type Material,
} from "@/lib/master/schemas";

export function MaterialForm({
  material,
  existingCodes,
  standardCost,
  priceOnly,
  canSeeCosts,
  factorsLocked = false,
  defaultType = "product",
  onCancel,
  onSaved,
}: {
  material: Material | null;
  existingCodes: string[];
  standardCost: number | undefined;
  priceOnly: boolean;
  canSeeCosts: boolean;
  /** Bucket capacity and unit weight can't be changed (only Admin may change them). */
  factorsLocked?: boolean;
  defaultType?: Material["type"];
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const { actor } = useCurrentUser();
  const [form, setForm] = useState({
    code: material?.code ?? "",
    name: material?.name ?? "",
    type: material?.type ?? defaultType,
    murReport: material?.murReport ?? (defaultType === "raw" ? "boulders" : "aggregates"),
    bucketCapacity: numberText(material?.bucketCapacity),
    unitWeight: numberText(material?.unitWeight),
    standardCost: numberText(standardCost),
    sellingPrice: numberText(material?.sellingPrice ?? 0),
    reorderPoint: numberText(material?.reorderPoint ?? 0),
    criticalLevel: numberText(material?.criticalLevel ?? 0),
    active: material?.active ?? true,
  });
  const [errors, setErrors] = useState<string[]>([]);
  const set = (field: keyof typeof form) => (value: string | boolean) => setForm((f) => ({ ...f, [field]: value }));

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const result = validateForm(materialSchema, {
      ...form,
      bucketCapacity: form.bucketCapacity.trim() === "" ? null : toNumber(form.bucketCapacity),
      unitWeight: form.unitWeight.trim() === "" ? null : toNumber(form.unitWeight),
      sellingPrice: toNumber(form.sellingPrice),
      reorderPoint: toNumber(form.reorderPoint),
      criticalLevel: toNumber(form.criticalLevel),
    });
    const problems = result.ok ? [] : [...result.errors];
    if (result.ok && !material && existingCodes.includes(result.value.code)) {
      problems.push(`A material with code ${result.value.code} already exists.`);
    }
    const cost = toNumber(form.standardCost);
    const changeCost = canSeeCosts && !priceOnly;
    if (changeCost && !(cost >= 0)) problems.push("Standard cost must be a number of 0 or more.");
    if (problems.length > 0 || !result.ok) {
      setErrors(problems);
      return;
    }
    const before = material ? (material as unknown as Record<string, unknown>) : null;
    saveThen(
      saveMaterial(
        actor,
        result.value,
        before,
        changeCost
          ? {
              standardCost: cost,
              before: standardCost === undefined ? null : { code: result.value.code, standardCost },
            }
          : null,
      ),
      () => onSaved(`Saved ${result.value.name}.`),
      (text) => setErrors([`Not saved: ${text}`]),
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {errors.length > 0 && (
        <Alert tone="error">
          <ul className="list-disc pl-4">
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </Alert>
      )}
      {priceOnly && <Alert tone="info">You can change the selling price only.</Alert>}
      {factorsLocked && !priceOnly && (
        <Alert tone="info">Only Admin can change the conversion factors (bucket capacity, unit weight).</Alert>
      )}
      <div className="grid grid-cols-2 gap-3">
        <TextField
          label="Code"
          value={form.code}
          onChange={(e) => set("code")(e.target.value.toUpperCase())}
          disabled={material !== null}
          hint={material ? "Admin: use Change code in the list." : "e.g. G1, AGG-34, BOULDERS"}
          required
        />
        <TextField
          label="Name"
          value={form.name}
          onChange={(e) => set("name")(e.target.value)}
          disabled={priceOnly}
          required
        />
        <SelectField label="Type" value={form.type} onChange={(e) => set("type")(e.target.value)} disabled={priceOnly}>
          {MATERIAL_TYPES.map((t) => (
            <option key={t} value={t}>
              {MATERIAL_TYPE_LABELS[t]}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Report"
          value={form.murReport}
          onChange={(e) => set("murReport")(e.target.value)}
          disabled={priceOnly}
        >
          {MUR_REPORTS.map((r) => (
            <option key={r} value={r}>
              {MUR_REPORT_LABELS[r]}
            </option>
          ))}
        </SelectField>
        <TextField
          label="Bucket capacity (cu.m)"
          inputMode="decimal"
          value={form.bucketCapacity}
          onChange={(e) => set("bucketCapacity")(e.target.value)}
          disabled={priceOnly || factorsLocked}
          hint="Loader bucket → cu.m · optional"
        />
        <TextField
          label="Unit weight (t/cu.m)"
          inputMode="decimal"
          value={form.unitWeight}
          onChange={(e) => set("unitWeight")(e.target.value)}
          disabled={priceOnly || factorsLocked}
          hint="Tonnes → cu.m · optional"
        />
        {canSeeCosts && (
          <TextField
            label="Standard cost (₱/cu.m)"
            inputMode="decimal"
            value={form.standardCost}
            onChange={(e) => set("standardCost")(e.target.value)}
            disabled={priceOnly}
            required={!priceOnly}
          />
        )}
        <TextField
          label="Selling price (₱/cu.m)"
          inputMode="decimal"
          value={form.sellingPrice}
          onChange={(e) => set("sellingPrice")(e.target.value)}
          required
        />
        <TextField
          label="Reorder point (cu.m)"
          inputMode="decimal"
          value={form.reorderPoint}
          onChange={(e) => set("reorderPoint")(e.target.value)}
          disabled={priceOnly}
          hint="Time to order / produce more"
        />
        <TextField
          label="Critical level (cu.m)"
          inputMode="decimal"
          value={form.criticalLevel}
          onChange={(e) => set("criticalLevel")(e.target.value)}
          disabled={priceOnly}
          hint="Dangerously low stock"
        />
      </div>
      <Checkbox
        label="Active"
        checked={form.active}
        disabled={priceOnly}
        onChange={(e) => set("active")(e.target.checked)}
      />
      {material && !priceOnly && (
        <p className="text-xs text-slate-500">
          Changing a conversion factor affects new entries only; past entries keep the factor they were recorded with.
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit">Save</Button>
      </div>
    </form>
  );
}
