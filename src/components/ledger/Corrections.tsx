"use client";

import { useState } from "react";
import { Alert, Badge, Button, Dialog, TextField } from "@/components/ui";
import { friendlyError } from "@/lib/format";
import type { Corrections } from "@/lib/corrections/data";
import { useOnline } from "@/lib/useOnline";

export type Notify = (tone: "success" | "error", text: string) => void;

/** "Voided" / "Void waiting for Admin" / "Edit waiting for Admin" for a saved entry or document. */
export function CorrectionBadge({ ids, corrections }: { ids: string[]; corrections: Corrections }) {
  if (ids.some((id) => corrections.voided.has(id))) return <Badge tone="red">Voided</Badge>;
  const pending = ids.map((id) => corrections.pending.get(id)).find(Boolean);
  if (pending === "void") return <Badge tone="sky">Void waiting for Admin</Badge>;
  if (pending === "edit") return <Badge tone="sky">Edit waiting for Admin</Badge>;
  return null;
}

/** True when a void or edit can be asked for: saved, not voided, nothing pending. */
export function canCorrect(ids: string[], corrections: Corrections, saved = true): boolean {
  return saved && corrections.ready && ids.every((id) => !corrections.voided.has(id) && !corrections.pending.has(id));
}

/**
 * Edit / Void buttons for one row of a recent list. Void asks why and sends the request;
 * Edit hands the row to the page, which loads it into the form.
 */
export function CorrectionActions({
  ids,
  summary,
  corrections,
  saved = true,
  onEdit,
  onVoid,
  notify,
}: {
  ids: string[];
  summary: string;
  corrections: Corrections;
  saved?: boolean;
  onEdit?: () => void;
  onVoid: (notes: string) => Promise<void>;
  notify: Notify;
}) {
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const badge = <CorrectionBadge ids={ids} corrections={corrections} />;
  if (!canCorrect(ids, corrections, saved)) return badge;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {badge}
      {onEdit && (
        <Button variant="ghost" className="px-2 py-1" disabled={!online} onClick={onEdit}>
          Edit<span className="sr-only"> {summary}</span>
        </Button>
      )}
      <Button variant="ghost" className="px-2 py-1 text-red-700" disabled={!online} onClick={() => setOpen(true)}>
        Void<span className="sr-only"> {summary}</span>
      </Button>
      <Dialog open={open} title="Request void" onClose={() => setOpen(false)}>
        <ReasonForm
          text={summary}
          action="Send void for approval"
          hint="The Admin approves. The entry is then cancelled and its stock effect reversed."
          onCancel={() => setOpen(false)}
          onConfirm={async (notes) => {
            setOpen(false);
            try {
              await onVoid(notes);
              notify("success", `Void of ${summary} sent to the Admin for approval.`);
            } catch (err) {
              notify("error", friendlyError(err));
            }
          }}
        />
      </Dialog>
    </span>
  );
}

export function ReasonForm({
  text,
  action,
  hint,
  onConfirm,
  onCancel,
}: {
  text: string;
  action: string;
  hint?: string;
  onConfirm: (notes: string) => void;
  onCancel: () => void;
}) {
  const [notes, setNotes] = useState("");
  const [missing, setMissing] = useState(false);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!notes.trim()) {
          setMissing(true);
          return;
        }
        onConfirm(notes.trim());
      }}
    >
      <p className="text-sm">{text}</p>
      {hint && <Alert tone="info">{hint}</Alert>}
      {missing && <Alert tone="error">Say why.</Alert>}
      <TextField
        label="Reason"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        maxLength={300}
        hint="e.g. double entry, wrong WS No., wrong quantity"
        autoFocus
      />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="danger">
          {action}
        </Button>
      </div>
    </form>
  );
}

/** Shown on a form while it holds an edit of a saved entry or document. */
export function EditBanner({
  label,
  notes,
  onNotes,
  onCancel,
}: {
  label: string;
  notes: string;
  onNotes: (value: string) => void;
  onCancel: () => void;
}) {
  return (
    <div className="space-y-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p>
          <span className="font-semibold">Editing {label}.</span> Correct the form, then send it. The Admin approves the
          change; until then the saved entry stays as it is.
        </p>
        <Button variant="secondary" onClick={onCancel}>
          Cancel edit
        </Button>
      </div>
      <TextField
        label="Reason for the edit"
        value={notes}
        onChange={(e) => onNotes(e.target.value)}
        maxLength={300}
        hint="e.g. wrong quantity, should be 15 cu.m"
        required
      />
    </div>
  );
}

/** Edit mode of an entry form: which saved entries the form replaces, and the reason. */
export function useEditMode() {
  const [editing, setEditing] = useState<{ ids: string[]; label: string; qdrNumber?: string } | null>(null);
  const [notes, setNotes] = useState("");
  const cancel = () => {
    setEditing(null);
    setNotes("");
  };
  const start = (ids: string[], label: string, qdrNumber?: string) => {
    setEditing({ ids, label, qdrNumber });
    setNotes("");
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const target = editing
    ? { ids: editing.ids, summary: editing.label, notes, qdrNumber: editing.qdrNumber, done: cancel }
    : null;
  return { editing, notes, setNotes, start, cancel, target };
}

/** Success/error line for void and edit requests sent from a list. */
export function useNotify() {
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const notify: Notify = (tone, text) => setMessage({ tone, text });
  const view = message ? <Alert tone={message.tone}>{message.text}</Alert> : null;
  return { notify, view, clear: () => setMessage(null) };
}
