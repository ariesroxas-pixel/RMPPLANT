"use client";

import { useMemo, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { FormErrors } from "@/components/master/PartyForm";
import { Alert, Badge, Button, Card, Dialog, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { formatDateTime, friendlyError } from "@/lib/format";
import { reversedEntryIds } from "@/lib/inventory/balances";
import {
  ADJUSTMENT_REASONS,
  decideRequest,
  submitRequest,
  useAdjustmentRequests,
  withdrawRequest,
  type AdjustmentRequest,
  type LedgerRow,
} from "@/lib/inventory/data";
import { reasonLabel } from "@/lib/inventory/mur";
import { useStock } from "@/lib/inventory/useStock";
import { useMasters, type Masters } from "@/lib/ledger/data";
import { requestVoid } from "@/lib/corrections/data";
import { ENTRY_TYPE_LABELS, ledgerDeltas, type FieldEntry, type LedgerEntry } from "@/lib/ledger/entries";
import { formatQty, toNumber } from "@/lib/master/form";
import { roundQty } from "@/lib/units";
import { PrintButton } from "@/components/PrintButton";
import { PrintHeading, PrintSheet, usePrintSheet } from "@/components/print/usePrintSheet";
import { useOnline } from "@/lib/useOnline";

const signed = (q: number) => `${q > 0 ? "+" : ""}${formatQty(q)}`;

function describeEntry(entry: LedgerEntry, masters: Masters): string {
  const parts = [`${ENTRY_TYPE_LABELS[entry.type]} ${entry.date}`];
  if ("qdrNumber" in entry) parts.push(`Q.DR# ${entry.qdrNumber}`);
  if ("formNumber" in entry && entry.formNumber)
    parts.push(`${entry.type === "feed" ? "LBB" : "LBA"}# ${entry.formNumber}`);
  if ("slipNumber" in entry && entry.slipNumber) parts.push(`WS No. ${entry.slipNumber}`);
  if ("adjustmentNumber" in entry && entry.adjustmentNumber) parts.push(String(entry.adjustmentNumber));
  parts.push(
    ledgerDeltas(entry)
      .map((d) => `${signed(d.quantity)} ${masters.materials.get(d.materialCode)?.name ?? d.materialCode}`)
      .join(", "),
  );
  return parts.join(" · ");
}

/** The changed PO / RS/PO in an edit request, e.g. "PO# 12 · BOULDERS 500". */
function describeDocument(payload: unknown, masters: Masters): string {
  const p = (payload ?? {}) as {
    poNumber?: string;
    docType?: string;
    docNumber?: string;
    date?: string;
    lines?: { materialCode: string; quantity: number; unit?: string }[];
  };
  const number = p.poNumber ? `PO# ${p.poNumber}` : `${p.docType ?? ""}# ${p.docNumber ?? ""}`;
  const lines = (p.lines ?? [])
    .map(
      (l) =>
        `${masters.materials.get(l.materialCode)?.name ?? l.materialCode} ${formatQty(l.quantity)} ${l.unit ?? "cu.m"}`,
    )
    .join(", ");
  return [number, p.date, lines].filter(Boolean).join(" · ");
}

function describeRequest(request: AdjustmentRequest, masters: Masters): string {
  if (request.kind === "reversal" || request.kind === "void" || request.kind === "document-void")
    return `Void: ${request.entrySummary}`;
  if (request.kind === "edit") {
    const corrected = ((request.payload as FieldEntry[] | null) ?? []).map((e) => describeEntry(e, masters));
    return `Edit: ${request.entrySummary} → ${corrected.join(" | ")}`;
  }
  if (request.kind === "document-edit")
    return `Edit: ${request.entrySummary} → ${describeDocument(request.payload, masters)}`;
  const name = masters.materials.get(request.materialCode)?.name ?? request.materialCode;
  const counted =
    request.mode === "count" && request.countedQuantity !== null
      ? ` (counted ${formatQty(request.countedQuantity)}, book ${formatQty(request.bookQuantity)})`
      : "";
  return `${request.number ? `${request.number} · ` : ""}${name} ${signed(request.quantity)} cu.m${counted}`;
}

const STATUS_BADGE: Record<AdjustmentRequest["status"], { tone: "slate" | "green" | "red" | "sky"; label: string }> = {
  pending: { tone: "sky", label: "Waiting for approval" },
  approved: { tone: "green", label: "Approved" },
  rejected: { tone: "red", label: "Rejected" },
  cancelled: { tone: "slate", label: "Withdrawn" },
};

type Decision = { request: AdjustmentRequest; decision: "approved" | "rejected" } | null;

export default function AdjustmentsPage() {
  const { can, actor, profile } = useCurrentUser();
  const online = useOnline();
  const masters = useMasters();
  const stock = useStock();
  const { requests, error } = useAdjustmentRequests();
  const canRequest = can("requestAdjustments");
  const canVoid = can("requestCorrections");
  const canApprove = can("approveAdjustments");
  const canApproveCorrections = can("approveCorrections");
  const mayDecide = (r: AdjustmentRequest) => (r.kind === "adjustment" ? canApprove : canApproveCorrections);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [decision, setDecision] = useState<Decision>(null);
  const [reversal, setReversal] = useState<LedgerRow | null>(null);

  const pending = (requests ?? []).filter((r) => r.status === "pending");
  const history = (requests ?? []).filter((r) => r.status !== "pending").slice(0, 50);
  const register = (requests ?? []).filter((r) => r.kind === "adjustment");
  const [detail, setDetail] = useState<AdjustmentRequest | null>(null);
  const sheet = usePrintSheet<AdjustmentRequest>();

  async function run(action: () => Promise<void>, success: string) {
    setMessage(null);
    try {
      await action();
      setMessage({ tone: "success", text: success });
    } catch (err) {
      setMessage({ tone: "error", text: friendlyError(err) });
    }
  }

  if (!canRequest && !canApprove && !canVoid)
    return <Alert tone="error">You don&apos;t have access to adjustments.</Alert>;

  return (
    <>
      <div className={sheet.screenClass}>
        <PageHeader
          title="Approvals & adjustments"
          description="Void and edit requests for entries, POs and RS/POs wait here for the Admin. Stock adjustments after a survey or count are approved by a Manager or Admin. Nobody approves their own request."
        />
        <div className="space-y-6">
          {!online && <Alert tone="warning">Requests and approvals need an internet connection.</Alert>}
          {message && <Alert tone={message.tone}>{message.text}</Alert>}
          {error && <Alert tone="error">{error}</Alert>}

          <Card title={`Waiting for approval (${pending.length})`}>
            {!requests ? (
              <Spinner />
            ) : (
              <DataTable
                caption="Requests waiting for approval"
                rows={pending}
                rowKey={(r) => r.id}
                empty="No requests waiting."
                columns={[
                  { header: "Request", cell: (r) => describeRequest(r, masters) },
                  { header: "Reason", cell: (r) => [reasonLabel(r.reason), r.notes].filter(Boolean).join(" — ") },
                  {
                    header: "Requested",
                    cell: (r) => (
                      <>
                        <div>{r.requestedByName}</div>
                        <div className="text-xs text-slate-500">{formatDateTime(r.requestedAt)}</div>
                      </>
                    ),
                  },
                  {
                    header: "",
                    className: "whitespace-nowrap text-right",
                    cell: (r) =>
                      r.requestedBy === profile.uid ? (
                        <Button
                          variant="ghost"
                          disabled={!online}
                          onClick={() => run(() => withdrawRequest(actor, r), "Request withdrawn.")}
                        >
                          Withdraw
                        </Button>
                      ) : mayDecide(r) ? (
                        <span className="inline-flex gap-2">
                          <Button
                            variant="secondary"
                            disabled={!online}
                            onClick={() => setDecision({ request: r, decision: "rejected" })}
                          >
                            Reject
                          </Button>
                          <Button disabled={!online} onClick={() => setDecision({ request: r, decision: "approved" })}>
                            Approve
                          </Button>
                        </span>
                      ) : (
                        <span className="text-xs text-slate-500">
                          {r.kind === "adjustment" ? "Needs a Manager or Admin" : "Needs an Admin"}
                        </span>
                      ),
                  },
                ]}
              />
            )}
          </Card>

          {canRequest && (
            <AdjustmentForm
              masters={masters}
              balances={stock.balances}
              disabled={!online || !stock.ready}
              onSubmit={(request, summary) =>
                run(() => submitRequest(actor, request, summary), "Request sent for approval.")
              }
            />
          )}

          {canVoid && (
            <ReversalPicker
              rows={stock.rows}
              requests={requests ?? []}
              masters={masters}
              disabled={!online}
              ready={stock.ready}
              onPick={setReversal}
            />
          )}

          {(canApprove || canApproveCorrections) && (
            <Card title="Stock adjustments (ADJ series)" actions={<PrintButton label="Print list" />}>
              {!requests ? (
                <Spinner />
              ) : (
                <DataTable
                  caption="Stock adjustments"
                  rows={register}
                  rowKey={(r) => r.id}
                  empty="No stock adjustments yet."
                  columns={[
                    { header: "ADJ No.", cell: (r) => r.number ?? "—", className: "font-mono whitespace-nowrap" },
                    { header: "Requested", cell: (r) => formatDateTime(r.requestedAt), className: "whitespace-nowrap" },
                    { header: "Material", cell: (r) => masters.materials.get(r.materialCode)?.name ?? r.materialCode },
                    { header: "Qty (cu.m)", numeric: true, cell: (r) => signed(r.quantity) },
                    { header: "Reason", cell: (r) => reasonLabel(r.reason) },
                    { header: "Requested by", cell: (r) => r.requestedByName },
                    {
                      header: "Status",
                      cell: (r) => <Badge tone={STATUS_BADGE[r.status].tone}>{STATUS_BADGE[r.status].label}</Badge>,
                    },
                    {
                      header: "",
                      className: "text-right print:hidden",
                      cell: (r) => (
                        <Button variant="secondary" onClick={() => setDetail(r)}>
                          Details<span className="sr-only"> {r.number}</span>
                        </Button>
                      ),
                    },
                  ]}
                />
              )}
            </Card>
          )}

          <Card title="History">
            {!requests ? (
              <Spinner />
            ) : (
              <DataTable
                caption="Decided requests"
                rows={history}
                rowKey={(r) => r.id}
                empty="No decided requests yet."
                columns={[
                  { header: "Request", cell: (r) => describeRequest(r, masters) },
                  { header: "Reason", cell: (r) => reasonLabel(r.reason) },
                  { header: "Requested by", cell: (r) => r.requestedByName },
                  {
                    header: "Decision",
                    cell: (r) => (
                      <>
                        <Badge tone={STATUS_BADGE[r.status].tone}>{STATUS_BADGE[r.status].label}</Badge>
                        <div className="text-xs text-slate-500">
                          {r.decidedByName} · {formatDateTime(r.decidedAt)}
                          {r.decisionNote ? ` · ${r.decisionNote}` : ""}
                        </div>
                      </>
                    ),
                  },
                ]}
              />
            )}
          </Card>
        </div>
      </div>

      <Dialog
        open={detail !== null}
        title={detail?.number ? `Stock adjustment ${detail.number}` : "Stock adjustment"}
        onClose={() => setDetail(null)}
      >
        {detail && (
          <div className="space-y-4">
            <AdjustmentDetails request={detail} masters={masters} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setDetail(null)}>
                Close
              </Button>
              <Button onClick={() => sheet.print(detail)}>Print</Button>
            </div>
          </div>
        )}
      </Dialog>
      {sheet.doc && (
        <PrintSheet>
          <PrintHeading
            title="STOCK ADJUSTMENT"
            code="Inventory adjustment"
            rev="Recorded in the MUR"
            number={<strong>{sheet.doc.number}</strong>}
          />
          <AdjustmentDetails request={sheet.doc} masters={masters} />
          <div className="mt-16 grid grid-cols-2 gap-10 text-center text-sm">
            <div>
              <div className="border-t border-black pt-1 font-semibold">{sheet.doc.requestedByName}</div>
              Requested by
            </div>
            <div>
              <div className="border-t border-black pt-1 font-semibold">{sheet.doc.decidedByName ?? "\u00a0"}</div>
              Approved by
            </div>
          </div>
        </PrintSheet>
      )}

      <Dialog
        open={decision !== null}
        title={decision?.decision === "approved" ? "Approve request" : "Reject request"}
        onClose={() => setDecision(null)}
      >
        {decision && (
          <DecisionForm
            text={describeRequest(decision.request, masters)}
            decision={decision.decision}
            onCancel={() => setDecision(null)}
            onConfirm={(note) => {
              const current = decision;
              setDecision(null);
              void run(
                () => decideRequest(actor, current.request, current.decision, note),
                current.decision === "approved" ? "Approved. The stock has been updated." : "Request rejected.",
              );
            }}
          />
        )}
      </Dialog>

      <Dialog open={reversal !== null} title="Request a void" onClose={() => setReversal(null)}>
        {reversal && (
          <ReversalForm
            text={describeEntry(reversal.entry, masters)}
            onCancel={() => setReversal(null)}
            onConfirm={(reason, notes) => {
              const row = reversal;
              setReversal(null);
              const summary = describeEntry(row.entry, masters);
              void run(
                () => requestVoid([row.id], summary, [reasonLabel(reason), notes].filter(Boolean).join(": ")),
                "Void request sent to the Admin for approval.",
              );
            }}
          />
        )}
      </Dialog>
    </>
  );
}

function AdjustmentForm({
  masters,
  balances,
  disabled,
  onSubmit,
}: {
  masters: Masters;
  balances: Record<string, number>;
  disabled: boolean;
  onSubmit: (request: Parameters<typeof submitRequest>[1], summary: string) => void;
}) {
  const materials = [...masters.materials.values()].filter((m) => m.active);
  const [materialCode, setMaterialCode] = useState("");
  const [mode, setMode] = useState<"count" | "change">("count");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("survey");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<string[]>([]);

  const code = materialCode || materials[0]?.code || "";
  const book = balances[code] ?? 0;
  const value = toNumber(amount);
  const change = Number.isNaN(value) ? null : mode === "count" ? roundQty(value - book) : roundQty(value);

  function submit() {
    const problems: string[] = [];
    if (!code) problems.push("Choose a material.");
    if (change === null) problems.push(mode === "count" ? "Enter the counted quantity." : "Enter the change in cu.m.");
    else if (mode === "count" && value < 0) problems.push("A counted quantity can't be negative.");
    else if (change === 0) problems.push("That matches the book balance; nothing to adjust.");
    if (problems.length > 0 || change === null) {
      setErrors(problems);
      return;
    }
    setErrors([]);
    const name = masters.materials.get(code)?.name ?? code;
    onSubmit(
      {
        kind: "adjustment",
        mode,
        materialCode: code,
        quantity: change,
        countedQuantity: mode === "count" ? value : null,
        bookQuantity: mode === "count" ? book : null,
        reason,
        notes: notes.trim(),
        entryId: "",
        entryType: "",
        entrySummary: "",
        lines: [],
      },
      `Requested adjustment ${name} ${signed(change)} cu.m (${reasonLabel(reason)})`,
    );
    setAmount("");
    setNotes("");
  }

  return (
    <Card title="Request an adjustment">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <FormErrors errors={errors} />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <SelectField label="Material" value={code} onChange={(e) => setMaterialCode(e.target.value)}>
            {materials.map((m) => (
              <option key={m.code} value={m.code}>
                {m.name}
              </option>
            ))}
          </SelectField>
          <SelectField label="Type" value={mode} onChange={(e) => setMode(e.target.value as "count" | "change")}>
            <option value="count">Set to counted quantity (survey)</option>
            <option value="change">Add or remove a quantity</option>
          </SelectField>
          <TextField
            label={mode === "count" ? "Counted quantity (cu.m)" : "Change (cu.m, use − to remove)"}
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            hint={`Book balance now: ${formatQty(book)} cu.m`}
          />
          <SelectField label="Reason" value={reason} onChange={(e) => setReason(e.target.value)}>
            {ADJUSTMENT_REASONS.filter((r) => r.value !== "entry-error").map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </SelectField>
          <TextField
            label="Notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="sm:col-span-2 lg:col-span-3"
            hint="e.g. survey reference, who counted"
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={disabled}>
            Send for approval
          </Button>
          {change !== null && change !== 0 && (
            <span className="text-sm">
              Adjustment: <span className="font-semibold tabular-nums">{signed(change)} cu.m</span>
            </span>
          )}
        </div>
      </form>
    </Card>
  );
}

function ReversalPicker({
  rows,
  requests,
  masters,
  disabled,
  ready,
  onPick,
}: {
  rows: LedgerRow[];
  requests: AdjustmentRequest[];
  masters: Masters;
  disabled: boolean;
  ready: boolean;
  onPick: (row: LedgerRow) => void;
}) {
  const [search, setSearch] = useState("");
  const candidates = useMemo(() => {
    const reversed = reversedEntryIds(rows);
    const requested = new Set(requests.filter((r) => r.status === "pending").flatMap((r) => r.entryIds));
    const term = search.trim().toLowerCase();
    return rows
      .filter(({ id, entry, pending }) => {
        if (pending || entry.type === "opening" || entry.type === "reversal" || entry.type === "adjustment")
          return false;
        if (reversed.has(id) || requested.has(id)) return false;
        return !term || describeEntry(entry, masters).toLowerCase().includes(term);
      })
      .reverse()
      .slice(0, 15);
  }, [rows, requests, masters, search]);

  return (
    <Card title="Void a wrong entry">
      <p className="mb-3 text-sm text-slate-600">
        To correct a saved entry, use Edit or Void in the list on its own page (delivery, loader bucket forms,
        withdrawal slip). Any entry can also be voided here. The Admin approves; entries still waiting to sync
        can&apos;t be voided yet.
      </p>
      <TextField
        label="Find an entry"
        placeholder="Q.DR#, date (2026-12-01), material or type"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="mb-3 max-w-md"
      />
      {!ready ? (
        <Spinner />
      ) : (
        <DataTable
          caption="Entries that can be reversed"
          rows={candidates}
          rowKey={(r) => r.id}
          empty="No matching entries."
          columns={[
            { header: "Entry", cell: (r) => describeEntry(r.entry, masters) },
            { header: "Entered by", cell: (r) => r.entry.createdByName ?? "—" },
            {
              header: "",
              className: "text-right",
              cell: (r) => (
                <Button variant="secondary" disabled={disabled} onClick={() => onPick(r)}>
                  Request void
                </Button>
              ),
            },
          ]}
        />
      )}
    </Card>
  );
}

function DecisionForm({
  text,
  decision,
  onConfirm,
  onCancel,
}: {
  text: string;
  decision: "approved" | "rejected";
  onConfirm: (note: string) => void;
  onCancel: () => void;
}) {
  const [note, setNote] = useState("");
  return (
    <div className="space-y-4">
      <p className="text-sm">{text}</p>
      {decision === "approved" && (
        <Alert tone="info">
          Approving writes the correction now: a void reverses the entry (dated today); an edit reverses it and records
          the corrected entry.
        </Alert>
      )}
      <TextField
        label={decision === "approved" ? "Note (optional)" : "Reason for rejecting"}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant={decision === "approved" ? "primary" : "danger"} onClick={() => onConfirm(note.trim())}>
          {decision === "approved" ? "Approve" : "Reject"}
        </Button>
      </div>
    </div>
  );
}

function ReversalForm({
  text,
  onConfirm,
  onCancel,
}: {
  text: string;
  onConfirm: (reason: string, notes: string) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState("entry-error");
  const [notes, setNotes] = useState("");
  return (
    <div className="space-y-4">
      <p className="text-sm">{text}</p>
      <SelectField label="Reason" value={reason} onChange={(e) => setReason(e.target.value)}>
        {ADJUSTMENT_REASONS.map((r) => (
          <option key={r.value} value={r.value}>
            {r.label}
          </option>
        ))}
      </SelectField>
      <TextField
        label="What was wrong?"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        hint="e.g. wrong quantity, should be 15 cu.m"
      />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button onClick={() => onConfirm(reason, notes.trim())}>Send for approval</Button>
      </div>
    </div>
  );
}

/** The full record of one stock adjustment (screen and print). */
function AdjustmentDetails({ request: r, masters }: { request: AdjustmentRequest; masters: Masters }) {
  const material = masters.materials.get(r.materialCode);
  const rows: [string, string][] = [
    ["ADJ No.", r.number ?? "—"],
    ["Material", material ? `${material.name} (${r.materialCode})` : r.materialCode],
    ["Type", r.mode === "count" ? "Physical count / survey" : "Quantity change"],
    ...(r.mode === "count"
      ? ([
          ["Counted (cu.m)", formatQty(r.countedQuantity)],
          ["Book balance (cu.m)", formatQty(r.bookQuantity)],
        ] as [string, string][])
      : []),
    ["Adjustment (cu.m)", signed(r.quantity)],
    ["Reason", reasonLabel(r.reason)],
    ["Notes", r.notes || "—"],
    ["Requested by", `${r.requestedByName} · ${formatDateTime(r.requestedAt)}`],
    ["Status", STATUS_BADGE[r.status].label],
    ["Decided by", r.decidedByName ? `${r.decidedByName} · ${formatDateTime(r.decidedAt)}` : "—"],
    ["Decision note", r.decisionNote || "—"],
  ];
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-slate-500 print:text-black">{k}</dt>
          <dd className="font-medium">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
