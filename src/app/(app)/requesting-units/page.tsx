"use client";

import { useState, type FormEvent } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { FormErrors } from "@/components/master/PartyForm";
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
import { useMasters } from "@/lib/ledger/data";
import { saveMaster, saveThen } from "@/lib/master/data";
import { validateForm } from "@/lib/master/form";
import { REQUESTING_UNIT_KINDS, requestingUnitSchema, type RequestingUnit } from "@/lib/master/schemas";
import { useOnline } from "@/lib/useOnline";

const KIND_LABEL: Record<RequestingUnit["kind"], string> = {
  plant: "Plant (uses RS)",
  project: "Project site (uses PO)",
};

export default function RequestingUnitsPage() {
  const { can } = useCurrentUser();
  const online = useOnline();
  const masters = useMasters();
  const [editing, setEditing] = useState<{ unit: RequestingUnit | null } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const canManage = can("manageRequestingUnits");
  const units = [...masters.requestingUnits.values()].sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name),
  );

  if (!can("viewOperations")) return <Alert tone="error">You don&apos;t have access to this page.</Alert>;

  return (
    <>
      <PageHeader
        title="Requesting plants & sites"
        description="Who withdraws aggregates: plants (Batching Plant, Asphalt Plant, Concrete Product Solutions) request by Requisition Slip; project sites by Purchase Order."
        actions={canManage && <Button onClick={() => setEditing({ unit: null })}>Add plant / site</Button>}
      />
      <div className="space-y-6">
        {message && <Alert tone="success">{message}</Alert>}
        {!online && canManage && (
          <Alert tone="warning">
            You&apos;re offline. Changes are saved on this computer and sync when you reconnect.
          </Alert>
        )}
        <Card>
          {!masters.ready ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Requesting plants and sites"
              rows={units}
              rowKey={(u) => u.code}
              empty="None yet."
              columns={[
                {
                  header: "Name",
                  cell: (u) => (
                    <>
                      <div className="font-medium">{u.name}</div>
                      <div className="font-mono text-xs text-slate-500">{u.code}</div>
                    </>
                  ),
                },
                { header: "Kind", cell: (u) => KIND_LABEL[u.kind] },
                {
                  header: "Status",
                  cell: (u) => (u.active ? <Badge tone="green">Active</Badge> : <Badge tone="red">Inactive</Badge>),
                },
                {
                  header: "",
                  cell: (u) =>
                    canManage && (
                      <Button variant="secondary" onClick={() => setEditing({ unit: u })}>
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
        open={editing !== null}
        title={editing?.unit ? `Edit ${editing.unit.name}` : "Add plant / site"}
        onClose={() => setEditing(null)}
      >
        {editing && (
          <UnitForm
            unit={editing.unit}
            existingCodes={units.map((u) => u.code)}
            onCancel={() => setEditing(null)}
            onSaved={(text) => {
              setEditing(null);
              setMessage(text);
            }}
          />
        )}
      </Dialog>
    </>
  );
}

function UnitForm({
  unit,
  existingCodes,
  onCancel,
  onSaved,
}: {
  unit: RequestingUnit | null;
  existingCodes: string[];
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const { actor } = useCurrentUser();
  const [form, setForm] = useState({
    code: unit?.code ?? "",
    name: unit?.name ?? "",
    kind: unit?.kind ?? "project",
    active: unit?.active ?? true,
  });
  const [errors, setErrors] = useState<string[]>([]);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const result = validateForm(requestingUnitSchema, form);
    const problems = result.ok ? [] : [...result.errors];
    if (result.ok && !unit && existingCodes.includes(result.value.code)) {
      problems.push(`Code ${result.value.code} already exists.`);
    }
    if (problems.length > 0 || !result.ok) {
      setErrors(problems);
      return;
    }
    saveThen(
      saveMaster(actor, "requestingUnits", result.value, unit as unknown as Record<string, unknown> | null),
      () => onSaved(`Saved ${result.value.name}.`),
      (text) => setErrors([`Not saved: ${text}`]),
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <FormErrors errors={errors} />
      <div className="grid grid-cols-2 gap-3">
        <TextField
          label="Code"
          value={form.code}
          onChange={(e) => setForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))}
          disabled={unit !== null}
          hint={unit ? "Codes can't be changed." : "e.g. SITE-TARLAC"}
          required
        />
        <TextField
          label="Name"
          value={form.name}
          onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
          required
        />
        <SelectField
          label="Kind"
          value={form.kind}
          onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value as RequestingUnit["kind"] }))}
          className="col-span-2"
        >
          {REQUESTING_UNIT_KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </SelectField>
      </div>
      <Checkbox
        label="Active"
        checked={form.active}
        onChange={(e) => setForm((f) => ({ ...f, active: e.target.checked }))}
      />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit">Save</Button>
      </div>
    </form>
  );
}
