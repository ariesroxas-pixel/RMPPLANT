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
import { ENTRY_TYPE_LABELS, ledgerDeltas, reversalLines, type LedgerEntry } from "@/lib/ledger/entries";
import { formatQty, toNumber } from "@/lib/master/form";
import { roundQty } from "@/lib/units";
import { useOnline } from "@/lib/useOnline";

const signed = (q: number) => `${q > 0 ? "+" : ""}${formatQty(q)}`;

function describeEntry(entry: LedgerEntry, masters: Masters): string {
  const parts = [`${ENTRY_TYPE_LABELS[entry.type]} ${entry.date}`];
  if ("qdrNumber" in entry) parts.push(`Q.DR# ${entry.qdrNumber}`);
  parts.push(
    ledgerDeltas(entry)
      .map((d) => `${signed(d.quantity)} ${masters.materials.get(d.materialCode)?.name ?? d.materialCode}`)
      .join(", "),
  );
  return parts.join(" · ");
}

function describeRequest(request: AdjustmentRequest, masters: Masters): string {
  if (request.kind === "reversal") return `Reverse: ${request.entrySummary}`;
  const name = masters.materials.get(request.materialCode)?.name ?? request.materialCode;
  const counted =
    request.mode === "count" && request.countedQuantity !== null
      ? ` (counted ${formatQty(request.countedQuantity)}, book ${formatQty(request.bookQuantity)})`
      : "";
  return `${name} ${signed(request.quantity)} cu.m${counted}`;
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
  const canApprove = can("approveAdjustments");
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [decision, setDecision] = useState<Decision>(null);
  const [reversal, setReversal] = useState<LedgerRow | null>(null);

  const pending = (requests ?? []).filter((r) => r.status === "pending");
  const history = (requests ?? []).filter((r) => r.status !== "pending").slice(0, 50);

  async function run(action: () => Promise<void>, success: string) {
    setMessage(null);
    try {
      await action();
      setMessage({ tone: "success", text: success });
    } catch (err) {
      setMessage({ tone: "error", text: friendlyError(err) });
    }
  }

  if (!canRequest && !canApprove) return <Alert tone="error">You don&apos;t have access to adjustments.</Alert>;

  return (
    <>
      <PageHeader
        title="Adjustments"
        description="Correct stock after a survey or count, or reverse a wrong entry. A Manager or Admin approves each request; nobody approves their own."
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
                    ) : canApprove ? (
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
                      <span className="text-xs text-slate-500">Needs a Manager</span>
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

        {canRequest && (
          <ReversalPicker
            rows={stock.rows}
            requests={requests ?? []}
            masters={masters}
            disabled={!online}
            ready={stock.ready}
            onPick={setReversal}
          />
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

      <Dialog open={reversal !== null} title="Request a reversal" onClose={() => setReversal(null)}>
        {reversal && (
          <ReversalForm
            text={describeEntry(reversal.entry, masters)}
            onCancel={() => setReversal(null)}
            onConfirm={(reason, notes) => {
              const row = reversal;
              setReversal(null);
              const summary = describeEntry(row.entry, masters);
              void run(
                () =>
                  submitRequest(
                    actor,
                    {
                      kind: "reversal",
                      mode: "reversal",
                      materialCode: "",
                      quantity: 0,
                      countedQuantity: null,
                      bookQuantity: null,
                      reason,
                      notes,
                      entryId: row.id,
                      entryType: row.entry.type,
                      entrySummary: summary,
                      lines: reversalLines(row.entry),
                    },
                    `Requested reversal of ${summary}`,
                  ),
                "Reversal request sent for approval.",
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
    const requested = new Set(
      requests.filter((r) => r.status === "pending" && r.kind === "reversal").map((r) => r.entryId),
    );
    const term = search.trim().toLowerCase();
    return rows
      .filter(({ id, entry, pending }) => {
        if (pending || entry.type === "opening" || entry.type === "reversal") return false;
        if (reversed.has(id) || requested.has(id)) return false;
        return !term || describeEntry(entry, masters).toLowerCase().includes(term);
      })
      .reverse()
      .slice(0, 15);
  }, [rows, requests, masters, search]);

  return (
    <Card title="Reverse a wrong entry">
      <p className="mb-3 text-sm text-slate-600">
        Entries can&apos;t be edited. To fix one, reverse it (after approval) and encode it again correctly. Only
        entries in open months are listed; entries still waiting to sync can&apos;t be reversed yet.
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
                  Request reversal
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
        <Alert tone="info">Approving writes the correction to the stock ledger now, dated today.</Alert>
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
