"use client";

import { useState, type FormEvent } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { FormErrors } from "@/components/master/PartyForm";
import { CorrectionBadge, ReasonForm, canCorrect } from "@/components/ledger/Corrections";
import { Alert, Badge, Button, Card, Dialog, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { requestDocumentEdit, requestDocumentVoid, useCorrections } from "@/lib/corrections/data";
import { friendlyError } from "@/lib/format";
import {
  DOC_TYPE_LABELS,
  SERVE_TONE,
  serveStatus,
  saveRequisition,
  setRequisitionStatus,
  useRequisitionProgress,
  type DocType,
  type Requisition,
  type RequisitionLine,
  type RequisitionProgress,
} from "@/lib/issuance/data";
import { activeOnly, todayInManila, useMasters } from "@/lib/ledger/data";
import { normalizeDocNumber } from "@/lib/ledger/entries";
import { formatQty, numberText, toNumber } from "@/lib/master/form";
import type { DocStatus } from "@/lib/receiving/data";
import { useOnline } from "@/lib/useOnline";

const UNIT_KIND: Record<DocType, "plant" | "project"> = { RS: "plant", PO: "project" };

export default function RequisitionsPage() {
  const { can } = useCurrentUser();
  const online = useOnline();
  const masters = useMasters();
  const { progress, error } = useRequisitionProgress();
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [editing, setEditing] = useState<Requisition | null>(null);
  const [voiding, setVoiding] = useState<Requisition | null>(null);
  const corrections = useCorrections();
  const [formKey, setFormKey] = useState(0);
  const canManage = can("manageRequisitions");

  if (!can("recordIssuance")) return <Alert tone="error">You don&apos;t have access to RS / PO entry.</Alert>;

  async function changeStatus(p: RequisitionProgress, status: DocStatus) {
    const r = p.requisition;
    const verb = { open: "Reopen", closed: "Close", cancelled: "Void" }[status];
    if (!window.confirm(`${verb} ${r.docType}# ${r.docNumber}?`)) return;
    try {
      await setRequisitionStatus(r.id, status);
      setMessage({ tone: "success", text: `${r.docType}# ${r.docNumber} is now ${status}.` });
    } catch (err) {
      setMessage({ tone: "error", text: friendlyError(err) });
    }
  }
  const unitName = (code: string) => masters.requestingUnits.get(code)?.name ?? code;
  const materialName = (code: string) => masters.materials.get(code)?.name ?? code;
  const keyOf = (r: Pick<Requisition, "docType" | "docNumber">) => `${r.docType}#${r.docNumber}`;

  return (
    <>
      <PageHeader
        title="Requisition slip / purchase order entry"
        description="Staff encode each Requisition Slip (RS) from the Batching Plant, Asphalt Plant or Concrete Product Solutions, and each Purchase Order (PO) from a project site. Aggregates are then withdrawn against it."
      />
      <div className="space-y-6">
        {!online && <Alert tone="warning">You&apos;re offline. RS / PO entries can be saved when you reconnect.</Alert>}
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {error && <Alert tone="error">{error}</Alert>}
        {!masters.ready ? (
          <Spinner />
        ) : (
          <Card title="New RS / PO">
            <RequisitionForm
              key={formKey}
              requisition={null}
              existing={(progress ?? []).map((p) => keyOf(p.requisition))}
              onSaved={(text) => {
                setMessage({ tone: "success", text });
                setFormKey((k) => k + 1);
              }}
            />
          </Card>
        )}
        <Card title="Requisition slips and purchase orders">
          {!progress ? (
            <Spinner />
          ) : (
            <DataTable
              caption="RS and PO"
              rows={progress}
              rowKey={(p) => p.requisition.id}
              empty="No RS / PO yet."
              columns={[
                { header: "Date", cell: (p) => p.requisition.date, className: "whitespace-nowrap" },
                {
                  header: "RS/PO #",
                  cell: (p) => `${p.requisition.docType}# ${p.requisition.docNumber}`,
                  className: "font-mono whitespace-nowrap",
                },
                {
                  header: "Requested for",
                  cell: (p) => (
                    <>
                      <div>{unitName(p.requisition.unitCode)}</div>
                      {p.requisition.project && <div className="text-xs text-slate-500">{p.requisition.project}</div>}
                    </>
                  ),
                },
                {
                  header: "Items (issued / requested)",
                  cell: (p) => (
                    <ul>
                      {p.lines.map((l) => (
                        <li key={l.index}>
                          {l.description || materialName(l.materialCode)}: {formatQty(l.issued)} /{" "}
                          {formatQty(l.quantity)} {l.unit}
                        </li>
                      ))}
                    </ul>
                  ),
                },
                { header: "Date needed", cell: (p) => p.requisition.dateNeeded ?? "—" },
                {
                  header: "Requested / approved by",
                  cell: (p) => (
                    <>
                      <div>{p.requisition.requestedBy || "—"}</div>
                      <div className="text-xs text-slate-500">{p.requisition.approvedBy || "—"}</div>
                    </>
                  ),
                },
                {
                  header: "Status",
                  cell: (p) => (
                    <div className="flex flex-wrap gap-1">
                      <Badge tone={SERVE_TONE[serveStatus(p)]}>{serveStatus(p)}</Badge>
                      <CorrectionBadge ids={[p.requisition.id]} corrections={corrections} />
                      {p.complete && <span className="text-xs text-slate-500">fully served</span>}
                    </div>
                  ),
                },
                {
                  header: "",
                  cell: (p) =>
                    p.requisition.status !== "cancelled" && (
                      <div className="flex flex-wrap gap-1">
                        {canCorrect([p.requisition.id], corrections) && (
                          <Button variant="secondary" disabled={!online} onClick={() => setEditing(p.requisition)}>
                            Edit
                          </Button>
                        )}
                        {canManage &&
                          (p.requisition.status === "open" ? (
                            <Button variant="secondary" disabled={!online} onClick={() => changeStatus(p, "closed")}>
                              Close
                            </Button>
                          ) : (
                            <Button variant="secondary" disabled={!online} onClick={() => changeStatus(p, "open")}>
                              Reopen
                            </Button>
                          ))}
                        {p.withdrawals.length === 0 && canCorrect([p.requisition.id], corrections) && (
                          <Button variant="secondary" disabled={!online} onClick={() => setVoiding(p.requisition)}>
                            Void
                          </Button>
                        )}
                      </div>
                    ),
                },
              ]}
            />
          )}
        </Card>
      </div>
      <Dialog
        open={editing !== null}
        title={`Request edit of ${editing?.docType ?? ""}# ${editing?.docNumber ?? ""}`}
        onClose={() => setEditing(null)}
      >
        {editing && (
          <RequisitionForm
            requisition={editing}
            request
            existing={(progress ?? []).map((p) => keyOf(p.requisition)).filter((k) => k !== keyOf(editing))}
            onCancel={() => setEditing(null)}
            onSaved={(text) => {
              setEditing(null);
              setMessage({ tone: "success", text });
            }}
          />
        )}
      </Dialog>

      <Dialog open={voiding !== null} title="Request void" onClose={() => setVoiding(null)}>
        {voiding && (
          <ReasonForm
            text={`Void ${voiding.docType}# ${voiding.docNumber}?`}
            action="Send void for approval"
            hint="The Admin approves. An RS/PO with withdrawals can't be voided: void its withdrawal slips first, or close it."
            onCancel={() => setVoiding(null)}
            onConfirm={async (notes) => {
              const r = voiding;
              setVoiding(null);
              const label = `${r.docType}# ${r.docNumber}`;
              try {
                await requestDocumentVoid("requisition", r.id, label, notes);
                setMessage({ tone: "success", text: `Void of ${label} sent to the Admin for approval.` });
              } catch (err) {
                setMessage({ tone: "error", text: friendlyError(err) });
              }
            }}
          />
        )}
      </Dialog>
    </>
  );
}

type LineForm = { materialCode: string; description: string; quantity: string; unit: RequisitionLine["unit"] };

function RequisitionForm({
  requisition,
  existing,
  onSaved,
  onCancel,
  request = false,
}: {
  requisition: Requisition | null;
  existing: string[];
  onSaved: (message: string) => void;
  onCancel?: () => void;
  /** Changes to a saved RS/PO are sent to the Admin for approval. */
  request?: boolean;
}) {
  const online = useOnline();
  const masters = useMasters();
  const aggregates = activeOnly(masters.materials);
  const units = activeOnly(masters.requestingUnits);
  const [form, setForm] = useState({
    docType: (requisition?.docType ?? "RS") as DocType,
    docNumber: requisition?.docNumber ?? "",
    unitCode: requisition?.unitCode ?? "",
    date: requisition?.date ?? todayInManila(),
    dateNeeded: requisition?.dateNeeded ?? "",
    requestedBy: requisition?.requestedBy ?? "",
    approvedBy: requisition?.approvedBy ?? "",
    project: requisition?.project ?? "",
    notes: requisition?.notes ?? "",
  });
  const blankLine = (): LineForm => ({
    materialCode: "",
    description: "",
    quantity: "",
    unit: "cu.m",
  });
  const [lines, setLines] = useState<LineForm[]>(
    requisition?.lines.map((l) => ({ ...l, quantity: numberText(l.quantity) })) ?? [blankLine()],
  );
  const [errors, setErrors] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (field: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [field]: value }));
  const setLine = (i: number, field: keyof LineForm, value: string) =>
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [field]: value } : l)));
  // Code and item description fill each other: type either one.
  const byName = (text: string) => aggregates.find(([, m]) => m.name.toLowerCase() === text.trim().toLowerCase())?.[0];
  const byCode = (text: string) => aggregates.find(([code]) => code === text.trim().toUpperCase())?.[0];
  const setCode = (i: number, value: string) =>
    setLines((ls) =>
      ls.map((l, j) => {
        if (j !== i) return l;
        const code = byCode(value);
        const name = code ? masters.materials.get(code)?.name : undefined;
        const keepDescription = l.description && !byName(l.description);
        return {
          ...l,
          materialCode: value.toUpperCase(),
          description: name && !keepDescription ? name : l.description,
        };
      }),
    );
  const setDescription = (i: number, value: string) =>
    setLines((ls) =>
      ls.map((l, j) => {
        if (j !== i) return l;
        const code = byName(value);
        return { ...l, description: value, materialCode: code ?? l.materialCode };
      }),
    );

  const lineMaterial = (code: string) => byCode(code) ?? "";
  const unitChoices = units.filter(([, u]) => u.kind === UNIT_KIND[form.docType]);
  const unitCode = unitChoices.some(([c]) => c === form.unitCode) ? form.unitCode : (unitChoices[0]?.[0] ?? "");

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const docNumber = normalizeDocNumber(form.docNumber);
    const problems: string[] = [];
    if (!docNumber) problems.push(`Enter the ${form.docType}#.`);
    if (existing.includes(`${form.docType}#${docNumber}`))
      problems.push(`${form.docType}# ${docNumber} already exists.`);
    if (!unitCode) problems.push(form.docType === "RS" ? "Choose the plant." : "Choose the project site.");
    if (form.dateNeeded && form.dateNeeded < form.date) problems.push("The date needed is before the RS/PO date.");
    const parsed: RequisitionLine[] = lines.map((l) => ({
      materialCode: lineMaterial(l.materialCode),
      description: l.description.trim() || (masters.materials.get(lineMaterial(l.materialCode))?.name ?? ""),
      quantity: toNumber(l.quantity),
      unit: l.unit,
    }));
    if (parsed.some((l) => !l.materialCode))
      problems.push("Every item needs a known code or item description (pick from the list).");
    if (parsed.some((l) => !(l.quantity > 0))) problems.push("Every quantity must be greater than 0.");
    if (request && !reason.trim()) problems.push("Give the reason for the edit.");
    setErrors(problems);
    if (problems.length > 0) return;
    setSaving(true);
    try {
      if (request && requisition) {
        const label = `${requisition.docType}# ${requisition.docNumber}`;
        await requestDocumentEdit(
          "requisition",
          requisition.id,
          { ...form, unitCode, docNumber, lines: parsed, notes: form.notes.trim() },
          label,
          reason.trim(),
        );
        onSaved(`Edit of ${label} sent to the Admin for approval.`);
        return;
      }
      await saveRequisition({
        id: requisition?.id,
        ...form,
        unitCode,
        docNumber,
        lines: parsed,
        notes: form.notes.trim(),
      });
      onSaved(`${requisition ? "Updated" : "Saved"} ${form.docType}# ${docNumber}.`);
    } catch (err) {
      setErrors([`Not saved: ${friendlyError(err)}`]);
    } finally {
      setSaving(false);
    }
  }

  if (aggregates.length === 0)
    return <Alert tone="warning">Add the aggregates (finished goods) in Materials first.</Alert>;

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <FormErrors errors={errors} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SelectField label="Type" value={form.docType} onChange={(e) => set("docType")(e.target.value)}>
          {(["RS", "PO"] as const).map((t) => (
            <option key={t} value={t}>
              {DOC_TYPE_LABELS[t]}
            </option>
          ))}
        </SelectField>
        <TextField
          label={`${form.docType} number`}
          value={form.docNumber}
          onChange={(e) => set("docNumber")(e.target.value.toUpperCase())}
          autoComplete="off"
          required
        />
        <SelectField
          label={form.docType === "RS" ? "Plant" : "Project site"}
          value={unitCode}
          onChange={(e) => set("unitCode")(e.target.value)}
        >
          {unitChoices.length === 0 && <option value="">None yet: add in Requesting plants & sites</option>}
          {unitChoices.map(([code, u]) => (
            <option key={code} value={code}>
              {u.name}
            </option>
          ))}
        </SelectField>
        <TextField label="Date" type="date" value={form.date} onChange={(e) => set("date")(e.target.value)} />
        <TextField
          label="Date needed"
          type="date"
          value={form.dateNeeded}
          min={form.date}
          onChange={(e) => set("dateNeeded")(e.target.value)}
        />
        <TextField
          label="Requested by"
          value={form.requestedBy}
          onChange={(e) => set("requestedBy")(e.target.value)}
          maxLength={100}
        />
        <TextField
          label="Approved by"
          value={form.approvedBy}
          onChange={(e) => set("approvedBy")(e.target.value)}
          maxLength={100}
        />
        <TextField
          label="Address / project"
          value={form.project}
          onChange={(e) => set("project")(e.target.value)}
          maxLength={150}
          hint="Shown on the withdrawal slip"
          className="sm:col-span-2"
        />
        <TextField label="Notes" value={form.notes} onChange={(e) => set("notes")(e.target.value)} maxLength={300} />
        {request && (
          <TextField
            label="Reason for the edit"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={300}
            hint="The Admin approves the change"
            required
          />
        )}
      </div>
      <div className="space-y-2">
        <div className="text-sm font-medium text-slate-700">Items</div>
        <p className="text-xs text-slate-500">Type the code or the item description; the other fills in.</p>
        <datalist id="rs-material-codes">
          {aggregates.map(([code, m]) => (
            <option key={code} value={code}>
              {m.name}
            </option>
          ))}
        </datalist>
        <datalist id="rs-material-names">
          {aggregates.map(([code, m]) => (
            <option key={code} value={m.name}>
              {code}
            </option>
          ))}
        </datalist>
        {lines.map((line, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2">
            <TextField
              label={`Item ${i + 1} code`}
              value={line.materialCode}
              onChange={(e) => setCode(i, e.target.value)}
              list="rs-material-codes"
              autoComplete="off"
              className="w-36"
              hint={line.materialCode && !lineMaterial(line.materialCode) ? "Unknown code" : undefined}
            />
            <TextField
              label="Item description"
              value={line.description}
              onChange={(e) => setDescription(i, e.target.value)}
              list="rs-material-names"
              autoComplete="off"
              className="min-w-48 flex-1"
              maxLength={100}
            />
            <TextField
              label="Qty"
              inputMode="decimal"
              value={line.quantity}
              onChange={(e) => setLine(i, "quantity", e.target.value)}
              className="w-28"
              required
            />
            <SelectField label="Unit" value={line.unit} onChange={(e) => setLine(i, "unit", e.target.value)}>
              <option value="cu.m">cu.m</option>
              <option value="ton">ton</option>
            </SelectField>
            {lines.length > 1 && (
              <Button variant="secondary" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                Remove
              </Button>
            )}
          </div>
        ))}
        {lines.length < 20 && (
          <Button variant="secondary" onClick={() => setLines((ls) => [...ls, blankLine()])}>
            Add item
          </Button>
        )}
      </div>
      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" disabled={!online || saving}>
          {saving ? "Saving…" : request ? "Send edit for approval" : "Save RS / PO"}
        </Button>
      </div>
    </form>
  );
}
