"use client";

import { useMemo, useState, type FormEvent } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  PageHeader,
  SelectField,
  Spinner,
  TextField,
} from "@/components/ui";
import { plain, renameMaterialCode, saveThen, saveMaster, useCollection } from "@/lib/master/data";
import { useOutbox } from "@/lib/data/outbox";
import { FormErrors } from "@/components/master/PartyForm";
import { friendlyError } from "@/lib/format";
import { formatPeso, formatQty, numberText, toNumber, validateForm } from "@/lib/master/form";
import {
  MATERIAL_TYPE_LABELS,
  MUR_REPORT_LABELS,
  PERCENT_TOLERANCE,
  designMixSchema,
  materialSchema,
  type DesignMix,
  type Material,
} from "@/lib/master/schemas";
import { useOnline } from "@/lib/useOnline";
import { MaterialForm } from "@/components/master/MaterialForm";

type MaterialDialog =
  { kind: "closed" } | { kind: "material"; material: Material | null } | { kind: "code"; material: Material };
type MixDialog = { kind: "closed" } | { kind: "mix"; mix: DesignMix | null };

export default function MaterialsPage() {
  const { can } = useCurrentUser();
  const online = useOnline();
  const canSeeCosts = can("viewCosts");
  const canManage = can("manageMaterials");
  const canPrice = can("managePrices");

  const materialsState = useCollection("materials", "code");
  const costsState = useCollection("materialCosts", undefined, canSeeCosts);
  const mixesState = useCollection("designMixes", "code");

  const materials = useMemo(
    () => (materialsState.records ?? []).map((r) => materialSchema.parse(plain(r.data))),
    [materialsState.records],
  );
  const costs = useMemo(
    () => new Map((costsState.records ?? []).map((r) => [r.id, Number(r.data.standardCost)])),
    [costsState.records],
  );
  const mixes = useMemo(
    () => (mixesState.records ?? []).map((r) => designMixSchema.parse(plain(r.data))),
    [mixesState.records],
  );
  const nameOf = (code: string) => materials.find((m) => m.code === code)?.name ?? code;

  const [materialDialog, setMaterialDialog] = useState<MaterialDialog>({ kind: "closed" });
  const [mixDialog, setMixDialog] = useState<MixDialog>({ kind: "closed" });
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const saved = (text: string) => setMessage({ tone: "success", text });

  const error = materialsState.error ?? mixesState.error ?? costsState.error;

  return (
    <>
      <PageHeader
        title="Materials & design mixes"
        description="Conversion factors, costs and prices for each material, and the base course design mixes."
      />
      <div className="space-y-6">
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {error && <Alert tone="error">{error}</Alert>}
        {!online && (canManage || canPrice) && (
          <Alert tone="warning">
            You&apos;re offline. Changes are saved on this computer and sync when you reconnect.
          </Alert>
        )}

        <Card
          title="Materials"
          actions={
            canManage && (
              <Button onClick={() => setMaterialDialog({ kind: "material", material: null })}>Add material</Button>
            )
          }
        >
          <p className="mb-3 text-xs text-slate-500">
            Bucket = cu.m per loader bucket · Unit wt = tons per cu.m · Costs and prices in ₱ per cu.m · Reorder and
            critical levels in cu.m · Only Admin can change the conversion factors of an existing material
          </p>
          {!materialsState.records ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Materials"
              rows={materials}
              rowKey={(m) => m.code}
              empty="No materials yet. Add them here or import them from Excel."
              columns={[
                {
                  header: "Material",
                  className: "whitespace-nowrap",
                  cell: (m) => (
                    <>
                      <div className="font-medium">{m.name}</div>
                      <div className="font-mono text-xs text-slate-500">{m.code}</div>
                    </>
                  ),
                },
                {
                  header: "Type",
                  className: "whitespace-nowrap",
                  cell: (m) => (
                    <>
                      <div>{MATERIAL_TYPE_LABELS[m.type]}</div>
                      <div className="text-xs text-slate-500">{MUR_REPORT_LABELS[m.murReport]}</div>
                    </>
                  ),
                },
                {
                  header: "Bucket",
                  numeric: true,
                  cell: (m) => (m.bucketCapacity === null ? "—" : formatQty(m.bucketCapacity)),
                },
                {
                  header: "Unit wt",
                  numeric: true,
                  cell: (m) => (m.unitWeight === null ? "—" : formatQty(m.unitWeight)),
                },
                ...(canSeeCosts
                  ? [{ header: "Std cost", numeric: true, cell: (m: Material) => formatPeso(costs.get(m.code)) }]
                  : []),
                { header: "Price", numeric: true, cell: (m) => formatPeso(m.sellingPrice) },
                { header: "Reorder at", numeric: true, cell: (m) => formatQty(m.reorderPoint) },
                { header: "Critical at", numeric: true, cell: (m) => formatQty(m.criticalLevel) },
                {
                  header: "Status",
                  cell: (m) => (m.active ? <Badge tone="green">Active</Badge> : <Badge tone="red">Inactive</Badge>),
                },
                {
                  header: "",
                  cell: (m) =>
                    (canManage || canPrice) && (
                      <span className="inline-flex gap-2">
                        <Button
                          variant="secondary"
                          onClick={() => setMaterialDialog({ kind: "material", material: m })}
                        >
                          Edit
                        </Button>
                        {can("changeMaterialCodes") && (
                          <Button variant="ghost" onClick={() => setMaterialDialog({ kind: "code", material: m })}>
                            Change code<span className="sr-only"> of {m.code}</span>
                          </Button>
                        )}
                      </span>
                    ),
                },
              ]}
            />
          )}
        </Card>

        <Card
          title="Design mixes (base course)"
          actions={
            canManage && (
              <Button onClick={() => setMixDialog({ kind: "mix", mix: null })} disabled={materials.length === 0}>
                Add design mix
              </Button>
            )
          }
        >
          <p className="mb-3 text-sm text-slate-600">
            Percentages are by volume. A recipe can&apos;t be changed after it is saved; create a new mix instead, so
            past blending entries always match the recipe they used.
          </p>
          {!mixesState.records ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Design mixes"
              rows={mixes}
              rowKey={(m) => m.code}
              empty="No design mixes yet."
              columns={[
                {
                  header: "Mix",
                  cell: (m) => (
                    <>
                      <div className="font-medium">{m.name}</div>
                      <div className="font-mono text-xs text-slate-500">{m.code}</div>
                    </>
                  ),
                },
                { header: "Produces", cell: (m) => nameOf(m.outputMaterial) },
                {
                  header: "Recipe",
                  cell: (m) => m.components.map((c) => `${nameOf(c.materialCode)} ${c.percent}%`).join(" · "),
                },
                {
                  header: "Status",
                  cell: (m) => (m.active ? <Badge tone="green">Active</Badge> : <Badge tone="red">Inactive</Badge>),
                },
                {
                  header: "",
                  cell: (m) =>
                    canManage && (
                      <Button variant="secondary" onClick={() => setMixDialog({ kind: "mix", mix: m })}>
                        Edit
                      </Button>
                    ),
                },
              ]}
            />
          )}
        </Card>
      </div>

      <Dialog
        open={materialDialog.kind === "code"}
        title={materialDialog.kind === "code" ? `Change code of ${materialDialog.material.name}` : "Change code"}
        onClose={() => setMaterialDialog({ kind: "closed" })}
      >
        {materialDialog.kind === "code" && (
          <ChangeCodeForm
            material={materialDialog.material}
            existingCodes={materials.map((m) => m.code)}
            online={online}
            onCancel={() => setMaterialDialog({ kind: "closed" })}
            onDone={(text) => {
              setMaterialDialog({ kind: "closed" });
              saved(text);
            }}
          />
        )}
      </Dialog>

      <Dialog
        open={materialDialog.kind === "material"}
        title={
          materialDialog.kind === "material" && materialDialog.material
            ? `Edit ${materialDialog.material.name}`
            : "Add material"
        }
        onClose={() => setMaterialDialog({ kind: "closed" })}
      >
        {materialDialog.kind === "material" && (
          <MaterialForm
            material={materialDialog.material}
            existingCodes={materials.map((m) => m.code)}
            standardCost={materialDialog.material ? costs.get(materialDialog.material.code) : undefined}
            priceOnly={!canManage}
            canSeeCosts={canSeeCosts}
            factorsLocked={materialDialog.material !== null && !can("changeConversionFactors")}
            onCancel={() => setMaterialDialog({ kind: "closed" })}
            onSaved={(text) => {
              setMaterialDialog({ kind: "closed" });
              saved(text);
            }}
          />
        )}
      </Dialog>

      <Dialog
        open={mixDialog.kind !== "closed"}
        title={mixDialog.kind === "mix" && mixDialog.mix ? `Edit ${mixDialog.mix.name}` : "Add design mix"}
        onClose={() => setMixDialog({ kind: "closed" })}
      >
        {mixDialog.kind === "mix" && (
          <MixForm
            mix={mixDialog.mix}
            materials={materials}
            existingCodes={mixes.map((m) => m.code)}
            onCancel={() => setMixDialog({ kind: "closed" })}
            onSaved={(text) => {
              setMixDialog({ kind: "closed" });
              saved(text);
            }}
          />
        )}
      </Dialog>
    </>
  );
}

function MixForm({
  mix,
  materials,
  existingCodes,
  onCancel,
  onSaved,
}: {
  mix: DesignMix | null;
  materials: Material[];
  existingCodes: string[];
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const { actor } = useCurrentUser();
  const outputs = materials.filter((m) => m.type === "blended");
  const inputs = materials.filter((m) => m.type === "product" || m.type === "byproduct");
  const [code, setCode] = useState(mix?.code ?? "");
  const [name, setName] = useState(mix?.name ?? "");
  const [outputMaterial, setOutputMaterial] = useState(mix?.outputMaterial ?? outputs[0]?.code ?? "");
  const [active, setActive] = useState(mix?.active ?? true);
  const [components, setComponents] = useState(
    mix?.components.map((c) => ({ materialCode: c.materialCode, percent: numberText(c.percent) })) ??
      inputs.slice(0, 4).map((m) => ({ materialCode: m.code, percent: "" })),
  );
  const [errors, setErrors] = useState<string[]>([]);
  const locked = mix !== null;
  const total = components.reduce((sum, c) => sum + (toNumber(c.percent) || 0), 0);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const result = validateForm(designMixSchema, {
      code,
      name,
      outputMaterial,
      active,
      components: components.map((c) => ({ materialCode: c.materialCode, percent: toNumber(c.percent) })),
    });
    const problems = result.ok ? [] : [...result.errors];
    if (result.ok && !mix && existingCodes.includes(result.value.code)) {
      problems.push(`A mix with code ${result.value.code} already exists.`);
    }
    if (!outputMaterial) problems.push("Add a blended material (e.g. Base Course) first.");
    if (problems.length > 0 || !result.ok) {
      setErrors(problems);
      return;
    }
    saveThen(
      saveMaster(actor, "designMixes", result.value, mix ? (mix as unknown as Record<string, unknown>) : null),
      () => onSaved(`Saved design mix ${result.value.name}.`),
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
      <div className="grid grid-cols-2 gap-3">
        <TextField
          label="Mix code"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          disabled={locked}
          hint={locked ? undefined : "e.g. BC-A"}
          required
        />
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} required />
        <SelectField
          label="Produces"
          value={outputMaterial}
          onChange={(e) => setOutputMaterial(e.target.value)}
          disabled={locked}
          className="col-span-2"
        >
          {outputs.length === 0 && <option value="">No blended materials yet</option>}
          {outputs.map((m) => (
            <option key={m.code} value={m.code}>
              {m.name}
            </option>
          ))}
        </SelectField>
      </div>

      <fieldset>
        <legend className="mb-1 text-sm font-medium text-slate-700">Recipe (% by volume)</legend>
        {locked && (
          <p className="mb-2 text-xs text-slate-500">The recipe can&apos;t be changed. Create a new mix instead.</p>
        )}
        <div className="space-y-2">
          {components.map((component, index) => (
            <div key={index} className="flex items-end gap-2">
              <SelectField
                label={`Material ${index + 1}`}
                value={component.materialCode}
                disabled={locked}
                className="flex-1"
                onChange={(e) =>
                  setComponents((list) =>
                    list.map((c, i) => (i === index ? { ...c, materialCode: e.target.value } : c)),
                  )
                }
              >
                {inputs.map((m) => (
                  <option key={m.code} value={m.code}>
                    {m.name}
                  </option>
                ))}
              </SelectField>
              <TextField
                label="%"
                inputMode="decimal"
                value={component.percent}
                disabled={locked}
                className="w-24"
                onChange={(e) =>
                  setComponents((list) => list.map((c, i) => (i === index ? { ...c, percent: e.target.value } : c)))
                }
              />
              {!locked && (
                <Button
                  variant="ghost"
                  aria-label={`Remove material ${index + 1}`}
                  onClick={() => setComponents((list) => list.filter((_, i) => i !== index))}
                >
                  ✕
                </Button>
              )}
            </div>
          ))}
        </div>
        <div className="mt-2 flex items-center justify-between text-sm">
          {!locked && components.length < 6 ? (
            <Button
              variant="ghost"
              onClick={() => setComponents((list) => [...list, { materialCode: inputs[0]?.code ?? "", percent: "" }])}
            >
              + Add material
            </Button>
          ) : (
            <span />
          )}
          <span className={Math.abs(total - 100) <= PERCENT_TOLERANCE ? "text-brand-700" : "text-amber-700"}>
            Total {Math.round(total * 1000) / 1000}%
          </span>
        </div>
      </fieldset>

      <Checkbox label="Active" checked={active} onChange={(e) => setActive(e.target.checked)} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit">Save</Button>
      </div>
    </form>
  );
}

/** Admin: changes a material's code in every record (ledger, PO, RS/PO, mixes, costs, closed months). */
function ChangeCodeForm({
  material,
  existingCodes,
  online,
  onCancel,
  onDone,
}: {
  material: Material;
  existingCodes: string[];
  online: boolean;
  onCancel: () => void;
  onDone: (text: string) => void;
}) {
  const [code, setCode] = useState("");
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const waiting = useOutbox().filter((i) => i.status === "waiting").length;
  const next = code.trim().toUpperCase();

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problems: string[] = [];
    if (!/^[A-Z0-9][A-Z0-9._-]{0,29}$/.test(next))
      problems.push("New code: letters, digits, dot, dash or underscore (up to 30), starting with a letter or digit.");
    else if (next === material.code) problems.push("The new code is the same as the old one.");
    else if (existingCodes.includes(next)) problems.push(`Code ${next} is already used by another material.`);
    if (!sure) problems.push("Tick the box to confirm.");
    setErrors(problems);
    if (problems.length > 0) return;
    setBusy(true);
    try {
      await renameMaterialCode(material.code, next);
      onDone(`Code changed: ${material.code} → ${next} (${material.name}). All records now use ${next}.`);
    } catch (err) {
      setErrors([`Not changed: ${friendlyError(err)}`]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <FormErrors errors={errors} />
      <p className="text-sm text-slate-600">
        The code changes everywhere at once: stock entries, POs, RS/POs, design mixes, standard cost, requests and
        closed months. The stock balance and history stay the same. The change is recorded in the audit log.
      </p>
      {waiting > 0 && (
        <Alert tone="warning">
          This computer has {waiting} entr{waiting === 1 ? "y" : "ies"} waiting to sync. Let them sync first.
        </Alert>
      )}
      <Alert tone="info">
        Entries typed offline with the old code are saved under the new code when they sync (as long as the old code
        isn&apos;t given to another material).
      </Alert>
      <div className="grid grid-cols-2 gap-3">
        <TextField label="Current code" value={material.code} readOnly />
        <TextField
          label="New code"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          maxLength={30}
          autoComplete="off"
          required
        />
      </div>
      <Checkbox
        label={`Yes, change ${material.code} to ${next || "the new code"} in all records`}
        checked={sure}
        onChange={(e) => setSure(e.target.checked)}
      />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !online || waiting > 0}>
          {busy ? "Changing…" : "Change code"}
        </Button>
      </div>
    </form>
  );
}
