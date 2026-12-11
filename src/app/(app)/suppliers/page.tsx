"use client";

import { useMemo, useState, type FormEvent } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { EMPTY_PARTY, FormErrors, PartyForm } from "@/components/master/PartyForm";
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
import { plain, saveThen, saveMaster, useCollection } from "@/lib/master/data";
import { formatQty, numberText, optionalNumber, toNumber, validateForm } from "@/lib/master/form";
import { roundQty } from "@/lib/units";
import {
  haulerSchema,
  plateId,
  supplierSchema,
  truckSchema,
  type Hauler,
  type Supplier,
  operatorSchema,
  suggestCode,
  type Operator,
  type Truck,
} from "@/lib/master/schemas";

type DialogState =
  | { kind: "closed" }
  | { kind: "supplier"; record: Supplier | null }
  | { kind: "hauler"; record: Hauler | null }
  | { kind: "truck"; record: Truck | null }
  | { kind: "operator"; record: Operator | null };

const statusBadge = (active: boolean) =>
  active ? <Badge tone="green">Active</Badge> : <Badge tone="red">Inactive</Badge>;

export default function SuppliersPage() {
  const { can, actor } = useCurrentUser();
  const canManage = can("manageSuppliersHaulersTrucks");

  const suppliersState = useCollection("suppliers", "name");
  const haulersState = useCollection("haulers", "name");
  const operatorsState = useCollection("operators", "name");
  const operators = useMemo(
    () => (operatorsState.records ?? []).map((r) => operatorSchema.parse(plain(r.data))),
    [operatorsState.records],
  );
  const trucksState = useCollection("trucks", "plateNumber");

  const suppliers = useMemo(
    () => (suppliersState.records ?? []).map((r) => supplierSchema.parse(plain(r.data))),
    [suppliersState.records],
  );
  const haulers = useMemo(
    () => (haulersState.records ?? []).map((r) => haulerSchema.parse(plain(r.data))),
    [haulersState.records],
  );
  const trucks = useMemo(
    () => (trucksState.records ?? []).map((r) => truckSchema.parse(plain(r.data))),
    [trucksState.records],
  );
  const haulerName = (code: string) => haulers.find((h) => h.code === code)?.name ?? code;

  const [dialog, setDialog] = useState<DialogState>({ kind: "closed" });
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const close = () => setDialog({ kind: "closed" });

  function save<K extends "suppliers" | "haulers" | "trucks" | "operators">(
    kind: K,
    record: Truck | Supplier | Hauler | Operator,
    before: unknown,
    label: string,
  ) {
    saveThen(
      saveMaster(actor, kind, record as never, (before as Record<string, unknown> | null) ?? null),
      () => {
        close();
        setMessage({ tone: "success", text: `Saved ${label}.` });
      },
      (text) => window.alert(`Not saved: ${text}`),
    );
  }

  const error = suppliersState.error ?? haulersState.error ?? trucksState.error ?? operatorsState.error;
  const dialogTitle =
    dialog.kind === "closed"
      ? ""
      : `${dialog.record ? "Edit" : "Add"} ${dialog.kind}${
          dialog.record ? ` ${"plateNumber" in dialog.record ? dialog.record.plateNumber : dialog.record.name}` : ""
        }`;

  const partyColumns = (kind: "supplier" | "hauler") => [
    {
      header: "Name",
      cell: (p: Supplier | Hauler) => (
        <>
          <div className="font-medium">{p.name}</div>
          <div className="font-mono text-xs text-slate-500">{p.code}</div>
        </>
      ),
    },
    {
      header: "Contact",
      cell: (p: Supplier | Hauler) => [p.contactPerson, p.phone].filter(Boolean).join(" · ") || "—",
    },
    { header: "Address", cell: (p: Supplier | Hauler) => p.address || "—" },
    { header: "Status", cell: (p: Supplier | Hauler) => statusBadge(p.active) },
    {
      header: "",
      cell: (p: Supplier | Hauler) =>
        canManage && (
          <Button variant="secondary" onClick={() => setDialog({ kind, record: p } as DialogState)}>
            Edit
          </Button>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Suppliers, trucks & operators"
        description="Who delivers boulders and RCA, who hauls aggregates out, each truck's body volume, and the loader operators."
      />
      <div className="space-y-6">
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {error && <Alert tone="error">{error}</Alert>}

        <Card
          title="Suppliers (Boulders, RCA)"
          actions={
            canManage && <Button onClick={() => setDialog({ kind: "supplier", record: null })}>Add supplier</Button>
          }
        >
          {!suppliersState.records ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Suppliers"
              rows={suppliers}
              rowKey={(s) => s.code}
              columns={partyColumns("supplier")}
              empty="No suppliers yet."
            />
          )}
        </Card>

        <Card
          title="Haulers"
          actions={canManage && <Button onClick={() => setDialog({ kind: "hauler", record: null })}>Add hauler</Button>}
        >
          {!haulersState.records ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Haulers"
              rows={haulers}
              rowKey={(h) => h.code}
              columns={partyColumns("hauler")}
              empty="No haulers yet."
            />
          )}
        </Card>

        <Card
          title="Trucks"
          actions={
            canManage && (
              <Button onClick={() => setDialog({ kind: "truck", record: null })} disabled={haulers.length === 0}>
                Add truck
              </Button>
            )
          }
        >
          {canManage && haulers.length === 0 && (
            <p className="mb-3 text-sm text-slate-600">Add a hauler first; every truck belongs to a hauler.</p>
          )}
          {!trucksState.records ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Trucks"
              rows={trucks}
              rowKey={(t) => plateId(t.plateNumber)}
              empty="No trucks yet."
              columns={[
                { header: "Plate no.", cell: (t) => <span className="font-mono">{t.plateNumber}</span> },
                { header: "Hauler", cell: (t) => haulerName(t.haulerCode) },
                { header: "Body volume (cu.m)", numeric: true, cell: (t) => formatQty(t.bodyVolume) },
                {
                  header: "L × W × H (m)",
                  cell: (t) =>
                    t.bodyLength && t.bodyWidth && t.bodyHeight
                      ? `${t.bodyLength} × ${t.bodyWidth} × ${t.bodyHeight}`
                      : "—",
                },
                { header: "Status", cell: (t) => statusBadge(t.active) },
                {
                  header: "",
                  cell: (t) =>
                    canManage && (
                      <Button variant="secondary" onClick={() => setDialog({ kind: "truck", record: t })}>
                        Edit
                      </Button>
                    ),
                },
              ]}
            />
          )}
        </Card>

        <Card
          title="Loader operators"
          actions={
            canManage && <Button onClick={() => setDialog({ kind: "operator", record: null })}>Add operator</Button>
          }
        >
          <p className="mb-3 text-sm text-slate-600">
            Operators don&apos;t sign in; their names are picked on the loader bucket forms.
          </p>
          {!operatorsState.records ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Loader operators"
              rows={operators}
              rowKey={(o) => o.code}
              empty="No operators yet."
              columns={[
                { header: "Name", cell: (o) => o.name },
                { header: "Code", cell: (o) => <span className="font-mono text-xs">{o.code}</span> },
                { header: "Status", cell: (o) => statusBadge(o.active) },
                {
                  header: "",
                  cell: (o) =>
                    canManage && (
                      <Button variant="secondary" onClick={() => setDialog({ kind: "operator", record: o })}>
                        Edit
                      </Button>
                    ),
                },
              ]}
            />
          )}
        </Card>
      </div>

      <Dialog open={dialog.kind !== "closed"} title={dialogTitle} onClose={close}>
        {dialog.kind === "supplier" && (
          <PartyForm
            schema={supplierSchema}
            initial={dialog.record ?? EMPTY_PARTY}
            isNew={!dialog.record}
            existingCodes={suppliers.map((s) => s.code)}
            label="supplier"
            onCancel={close}
            onSubmit={(record) => save("suppliers", record, dialog.record, record.name)}
          />
        )}
        {dialog.kind === "hauler" && (
          <PartyForm
            schema={haulerSchema}
            initial={dialog.record ?? EMPTY_PARTY}
            isNew={!dialog.record}
            existingCodes={haulers.map((h) => h.code)}
            label="hauler"
            onCancel={close}
            onSubmit={(record) => save("haulers", record, dialog.record, record.name)}
          />
        )}
        {dialog.kind === "operator" && (
          <OperatorForm
            operator={dialog.record}
            existingCodes={operators.map((o) => o.code)}
            onCancel={close}
            onSubmit={(record) => save("operators", record, dialog.record, record.name)}
          />
        )}
        {dialog.kind === "truck" && (
          <TruckForm
            truck={dialog.record}
            haulers={haulers}
            existingIds={trucks.map((t) => plateId(t.plateNumber))}
            onCancel={close}
            onSubmit={(record) => save("trucks", record, dialog.record, `truck ${record.plateNumber}`)}
          />
        )}
      </Dialog>
    </>
  );
}

function TruckForm({
  truck,
  haulers,
  existingIds,
  onSubmit,
  onCancel,
}: {
  truck: Truck | null;
  haulers: Hauler[];
  existingIds: string[];
  onSubmit: (truck: Truck) => void;
  onCancel: () => void;
}) {
  const [plateNumber, setPlateNumber] = useState(truck?.plateNumber ?? "");
  const [haulerCode, setHaulerCode] = useState(truck?.haulerCode ?? haulers.find((h) => h.active)?.code ?? "");
  const [bodyVolume, setBodyVolume] = useState(numberText(truck?.bodyVolume));
  const [dims, setDims] = useState({
    length: numberText(truck?.bodyLength),
    width: numberText(truck?.bodyWidth),
    height: numberText(truck?.bodyHeight),
  });
  const [active, setActive] = useState(truck?.active ?? true);
  const [errors, setErrors] = useState<string[]>([]);
  const l = optionalNumber(dims.length);
  const w = optionalNumber(dims.width);
  const h = optionalNumber(dims.height);
  // With the body dimensions the volume is L × W × H.
  const dimVolume = l! > 0 && w! > 0 && h! > 0 ? roundQty(l! * w! * h!) : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    const result = validateForm(truckSchema, {
      plateNumber,
      haulerCode,
      bodyVolume: dimVolume ?? toNumber(bodyVolume),
      bodyLength: l,
      bodyWidth: w,
      bodyHeight: h,
      active,
    });
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    if (!truck && existingIds.includes(plateId(result.value.plateNumber))) {
      setErrors([`Truck ${result.value.plateNumber} is already listed.`]);
      return;
    }
    onSubmit(result.value);
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <FormErrors errors={errors} />
      <div className="grid grid-cols-2 gap-3">
        <TextField
          label="Plate number"
          value={plateNumber}
          onChange={(e) => setPlateNumber(e.target.value.toUpperCase())}
          disabled={truck !== null}
          hint={truck ? "Plate numbers can't be changed." : "e.g. ABC 1234"}
          required
        />
        <TextField
          label="Body volume (cu.m)"
          inputMode="decimal"
          value={dimVolume !== null ? String(dimVolume) : bodyVolume}
          onChange={(e) => setBodyVolume(e.target.value)}
          readOnly={dimVolume !== null}
          hint={dimVolume !== null ? "Length × width × height" : "Or fill in the body dimensions below"}
          required
        />
        <fieldset className="col-span-2">
          <legend className="mb-1 text-sm font-medium text-slate-700">
            Body dimensions (m) — fills in L × W × H on delivery and withdrawal slips
          </legend>
          <div className="grid grid-cols-3 gap-3">
            {(["length", "width", "height"] as const).map((k) => (
              <TextField
                key={k}
                label={`Body ${k} (m)`}
                inputMode="decimal"
                value={dims[k]}
                onChange={(e) => setDims((d) => ({ ...d, [k]: e.target.value }))}
              />
            ))}
          </div>
        </fieldset>
        <SelectField
          label="Hauler"
          value={haulerCode}
          onChange={(e) => setHaulerCode(e.target.value)}
          className="col-span-2"
        >
          {haulers.map((h) => (
            <option key={h.code} value={h.code}>
              {h.name}
              {h.active ? "" : " (inactive)"}
            </option>
          ))}
        </SelectField>
      </div>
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

function OperatorForm({
  operator,
  existingCodes,
  onSubmit,
  onCancel,
}: {
  operator: Operator | null;
  existingCodes: string[];
  onSubmit: (operator: Operator) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(operator?.name ?? "");
  const [code, setCode] = useState(operator?.code ?? "");
  const [codeTouched, setCodeTouched] = useState(operator !== null);
  const [active, setActive] = useState(operator?.active ?? true);
  const [errors, setErrors] = useState<string[]>([]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const result = validateForm(operatorSchema, { code, name, active });
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    if (!operator && existingCodes.includes(result.value.code)) {
      setErrors([`An operator with code ${result.value.code} already exists.`]);
      return;
    }
    onSubmit(result.value);
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <FormErrors errors={errors} />
      <TextField
        label="Full name"
        value={name}
        required
        onChange={(e) => {
          setName(e.target.value);
          if (!codeTouched) setCode(suggestCode(e.target.value));
        }}
      />
      <TextField
        label="Code"
        value={code}
        required
        disabled={operator !== null}
        hint={operator ? "Codes can't be changed." : "Suggested from the name"}
        onChange={(e) => {
          setCodeTouched(true);
          setCode(e.target.value.toUpperCase());
        }}
      />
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
