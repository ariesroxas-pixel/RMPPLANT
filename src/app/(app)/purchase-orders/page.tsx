"use client";

import { useState, type FormEvent } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { AddItemButton } from "@/components/master/AddItemButton";
import { FormErrors } from "@/components/master/PartyForm";
import { CorrectionBadge, ReasonForm, canCorrect } from "@/components/ledger/Corrections";
import { Alert, Badge, Button, Card, Dialog, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { requestDocumentEdit, requestDocumentVoid, useCorrections } from "@/lib/corrections/data";
import { friendlyError } from "@/lib/format";
import { activeOnly, todayInManila, useMasters } from "@/lib/ledger/data";
import { normalizeDocNumber } from "@/lib/ledger/entries";
import { formatPeso as peso, formatQty, numberText, toNumber } from "@/lib/master/form";

import {
  savePurchaseOrder,
  STATUS_TONE,
  setPurchaseOrderStatus,
  usePoProgress,
  type DocStatus,
  type PoProgress,
  type PurchaseOrder,
} from "@/lib/receiving/data";
import { useOnline } from "@/lib/useOnline";

export default function PurchaseOrdersPage() {
  const { can } = useCurrentUser();
  const online = useOnline();
  const masters = useMasters();
  const { progress, error } = usePoProgress();
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [editing, setEditing] = useState<PurchaseOrder | null>(null);
  const [voiding, setVoiding] = useState<PurchaseOrder | null>(null);
  const corrections = useCorrections();
  const [formKey, setFormKey] = useState(0);
  const canManage = can("managePurchaseOrders");
  const [search, setSearch] = useState("");
  const term = search.trim().toUpperCase();
  const shown = (progress ?? []).filter(
    (p) => !term || p.order.poNumber.includes(term) || p.order.rsReference.includes(term),
  );

  if (!can("recordReceiving")) return <Alert tone="error">You don&apos;t have access to purchase orders.</Alert>;

  async function changeStatus(p: PoProgress, status: DocStatus) {
    const verb = { open: "Reopen", closed: "Close", cancelled: "Void" }[status];
    if (!window.confirm(`${verb} PO# ${p.order.poNumber}?`)) return;
    try {
      await setPurchaseOrderStatus(p.order.id, status);
      setMessage({ tone: "success", text: `PO# ${p.order.poNumber} is now ${status}.` });
    } catch (err) {
      setMessage({ tone: "error", text: friendlyError(err) });
    }
  }

  const supplierName = (code: string) => masters.suppliers.get(code)?.name ?? code;
  const materialName = (code: string) => masters.materials.get(code)?.name ?? code;

  return (
    <>
      <PageHeader
        title="Purchase order entry"
        description="MIC staff encode each purchase order for raw materials (Boulders, RCA) before deliveries arrive. Deliveries are received against the PO#."
        actions={
          <AddItemButton
            existingCodes={[...masters.materials.keys()]}
            onSaved={(text) => setMessage({ tone: "success", text })}
          />
        }
      />
      <div className="space-y-6">
        {!online && <Alert tone="warning">You&apos;re offline. Purchase orders can be saved when you reconnect.</Alert>}
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {error && <Alert tone="error">{error}</Alert>}
        {!masters.ready ? (
          <Spinner />
        ) : (
          <Card title="New purchase order">
            <PoForm
              key={formKey}
              order={null}
              existing={(progress ?? []).map((p) => p.order.poNumber)}
              onSaved={(text) => {
                setMessage({ tone: "success", text });
                setFormKey((k) => k + 1);
              }}
            />
          </Card>
        )}

        <Card title="Purchase orders">
          <TextField
            label="Find PO#"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="PO# or RS# reference"
            className="mb-3 max-w-sm"
          />
          {!progress ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Purchase orders"
              rows={shown}
              rowKey={(p) => p.order.id}
              empty={term ? `No PO# matching ${term}.` : "No purchase orders yet."}
              columns={[
                { header: "Date", cell: (p) => p.order.date, className: "whitespace-nowrap" },
                {
                  header: "PO#",
                  cell: (p) => (
                    <>
                      <div className="font-mono">{p.order.poNumber}</div>
                      {p.order.rsReference && <div className="text-xs text-slate-500">RS# {p.order.rsReference}</div>}
                    </>
                  ),
                },
                { header: "Supplier", cell: (p) => supplierName(p.order.supplierCode) },
                {
                  header: "Materials",
                  cell: (p) =>
                    p.order.lines
                      .map(
                        (l) =>
                          `${materialName(l.materialCode)} ${formatQty(l.quantity)}${l.unitPrice !== undefined ? ` @ ${peso(l.unitPrice)}` : ""}`,
                      )
                      .join(" · "),
                },
                { header: "Ordered", numeric: true, cell: (p) => formatQty(p.ordered) },
                {
                  header: "Amount",
                  numeric: true,
                  cell: (p) =>
                    p.order.lines.some((l) => l.unitPrice !== undefined)
                      ? peso(p.order.lines.reduce((sum, l) => sum + l.quantity * (l.unitPrice ?? 0), 0))
                      : "—",
                },
                { header: "Delivered", numeric: true, cell: (p) => formatQty(p.delivered) },
                { header: "Balance", numeric: true, cell: (p) => formatQty(p.balance) },
                {
                  header: "Status",
                  cell: (p) => (
                    <span className="flex flex-wrap items-center gap-1">
                      <Badge tone={STATUS_TONE[p.order.status]}>
                        {p.order.status === "cancelled" ? "void" : p.order.status}
                      </Badge>
                      <CorrectionBadge ids={[p.order.id]} corrections={corrections} />
                    </span>
                  ),
                },
                { header: "Encoded by", cell: (p) => p.order.createdByName },
                {
                  header: "",
                  cell: (p) =>
                    p.order.status !== "cancelled" && (
                      <div className="flex flex-wrap gap-1">
                        {canCorrect([p.order.id], corrections) && (
                          <Button variant="secondary" disabled={!online} onClick={() => setEditing(p.order)}>
                            Edit
                          </Button>
                        )}
                        {canManage &&
                          (p.order.status === "open" ? (
                            <Button variant="secondary" disabled={!online} onClick={() => changeStatus(p, "closed")}>
                              Close
                            </Button>
                          ) : (
                            <Button variant="secondary" disabled={!online} onClick={() => changeStatus(p, "open")}>
                              Reopen
                            </Button>
                          ))}
                        {p.deliveries.length === 0 && canCorrect([p.order.id], corrections) && (
                          <Button variant="secondary" disabled={!online} onClick={() => setVoiding(p.order)}>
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
        title={`Request edit of PO# ${editing?.poNumber ?? ""}`}
        onClose={() => setEditing(null)}
      >
        {editing && (
          <PoForm
            order={editing}
            request
            existing={(progress ?? []).map((p) => p.order.poNumber).filter((n) => n !== editing.poNumber)}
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
            text={`Void PO# ${voiding.poNumber}?`}
            action="Send void for approval"
            hint="The Admin approves. A PO with deliveries can't be voided: void its deliveries first, or close it."
            onCancel={() => setVoiding(null)}
            onConfirm={async (notes) => {
              const po = voiding;
              setVoiding(null);
              try {
                await requestDocumentVoid("purchaseOrder", po.id, `PO# ${po.poNumber}`, notes);
                setMessage({ tone: "success", text: `Void of PO# ${po.poNumber} sent to the Admin for approval.` });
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

function PoForm({
  order,
  existing,
  onSaved,
  onCancel,
  request = false,
}: {
  order: PurchaseOrder | null;
  existing: string[];
  onSaved: (message: string) => void;
  onCancel?: () => void;
  /** Changes to a saved PO are sent to the Admin for approval. */
  request?: boolean;
}) {
  const online = useOnline();
  const masters = useMasters();
  const suppliers = activeOnly(masters.suppliers);
  const raw = activeOnly(masters.materials).filter(([, m]) => m.type === "raw");
  const [form, setForm] = useState({
    rsReference: order?.rsReference ?? "",
    poNumber: order?.poNumber ?? "",
    supplierCode: order?.supplierCode ?? suppliers[0]?.[0] ?? "",
    date: order?.date ?? todayInManila(),
    notes: order?.notes ?? "",
  });
  const [lines, setLines] = useState(
    order?.lines.map((l) => ({
      materialCode: l.materialCode,
      quantity: numberText(l.quantity),
      unitPrice: l.unitPrice === undefined ? "" : numberText(l.unitPrice),
    })) ?? [{ materialCode: raw[0]?.[0] ?? "", quantity: "", unitPrice: "" }],
  );
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [reason, setReason] = useState("");
  const set = (field: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [field]: value }));
  const setLine = (i: number, field: "materialCode" | "quantity" | "unitPrice", value: string) =>
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [field]: value } : l)));
  // Master data may still be loading when the form first renders: fall back to the first choice.
  const supplierCode = form.supplierCode || suppliers[0]?.[0] || "";
  const lineMaterial = (code: string) => code || raw[0]?.[0] || "";

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const poNumber = normalizeDocNumber(form.poNumber);
    const problems: string[] = [];
    if (!poNumber) problems.push("Enter the PO#.");
    if (existing.includes(poNumber)) problems.push(`PO# ${poNumber} already exists.`);
    if (!supplierCode) problems.push("Choose the supplier.");
    const parsed = lines.map((l) => ({
      materialCode: lineMaterial(l.materialCode),
      quantity: toNumber(l.quantity),
      ...(l.unitPrice.trim() === "" ? {} : { unitPrice: toNumber(l.unitPrice) }),
    }));
    if (parsed.some((l) => l.unitPrice !== undefined && !(l.unitPrice >= 0)))
      problems.push("Price per item must be a number from 0.");
    if (parsed.length === 0) problems.push("Add at least one material.");
    if (parsed.some((l) => !l.materialCode)) problems.push("Choose a material on every line.");
    if (parsed.some((l) => !(l.quantity > 0))) problems.push("Every quantity must be greater than 0.");
    if (new Set(parsed.map((l) => l.materialCode)).size !== parsed.length) {
      problems.push("Each material can appear only once on a PO.");
    }
    if (request && !reason.trim()) problems.push("Give the reason for the edit.");
    setErrors(problems);
    if (problems.length > 0) return;
    setSaving(true);
    try {
      if (request && order) {
        await requestDocumentEdit(
          "purchaseOrder",
          order.id,
          { ...form, supplierCode, poNumber, lines: parsed, notes: form.notes.trim() },
          `PO# ${order.poNumber}`,
          reason.trim(),
        );
        onSaved(`Edit of PO# ${order.poNumber} sent to the Admin for approval.`);
        return;
      }
      await savePurchaseOrder({
        id: order?.id,
        ...form,
        supplierCode,
        poNumber,
        lines: parsed,
        notes: form.notes.trim(),
      });
      onSaved(`${order ? "Updated" : "Saved"} PO# ${poNumber}.`);
    } catch (err) {
      setErrors([`Not saved: ${friendlyError(err)}`]);
    } finally {
      setSaving(false);
    }
  }

  if (suppliers.length === 0 || raw.length === 0) {
    return (
      <Alert tone="warning">
        Add at least one supplier (Master data → Suppliers) and one raw material (Add item) first.
      </Alert>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <FormErrors errors={errors} />
      <div className="grid gap-3 sm:grid-cols-3">
        <TextField
          label="PO#"
          value={form.poNumber}
          onChange={(e) => set("poNumber")(e.target.value.toUpperCase())}
          autoComplete="off"
          required
        />
        <SelectField label="Supplier" value={supplierCode} onChange={(e) => set("supplierCode")(e.target.value)}>
          {suppliers.map(([code, s]) => (
            <option key={code} value={code}>
              {s.name}
            </option>
          ))}
        </SelectField>
        <TextField label="PO date" type="date" value={form.date} onChange={(e) => set("date")(e.target.value)} />
        <TextField
          label="RS# reference"
          value={form.rsReference}
          onChange={(e) => set("rsReference")(e.target.value.toUpperCase())}
          maxLength={40}
          hint="The RS this PO was raised for (optional)"
        />
      </div>
      <div className="space-y-2">
        <div className="text-sm font-medium text-slate-700">Materials ordered</div>
        {lines.map((line, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2">
            <SelectField
              label={`Material ${i + 1}`}
              value={lineMaterial(line.materialCode)}
              onChange={(e) => setLine(i, "materialCode", e.target.value)}
              className="min-w-48 flex-1"
            >
              {raw.map(([code, m]) => (
                <option key={code} value={code}>
                  {m.name}
                </option>
              ))}
            </SelectField>
            <TextField
              label="Quantity (cu.m)"
              inputMode="decimal"
              value={line.quantity}
              onChange={(e) => setLine(i, "quantity", e.target.value)}
              className="w-40"
              required
            />
            <TextField
              label="Price per item (₱/cu.m)"
              inputMode="decimal"
              value={line.unitPrice}
              onChange={(e) => setLine(i, "unitPrice", e.target.value)}
              className="w-44"
            />
            {toNumber(line.quantity) > 0 && toNumber(line.unitPrice) > 0 && (
              <span className="pb-2 text-sm text-slate-600 tabular-nums">
                = {peso(toNumber(line.quantity) * toNumber(line.unitPrice))}
              </span>
            )}
            {lines.length > 1 && (
              <Button variant="secondary" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                Remove
              </Button>
            )}
          </div>
        ))}
        {lines.length < 20 && (
          <Button
            variant="secondary"
            onClick={() => setLines((ls) => [...ls, { materialCode: raw[0]?.[0] ?? "", quantity: "", unitPrice: "" }])}
          >
            Add line
          </Button>
        )}
      </div>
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
      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" disabled={!online || saving}>
          {saving ? "Saving…" : request ? "Send edit for approval" : "Save PO"}
        </Button>
      </div>
    </form>
  );
}
