"use client";

import type { ReactNode } from "react";
import { Alert, Badge, Button } from "@/components/ui";
import { ENTRY_TYPE_LABELS } from "@/lib/ledger/entries";
import { discardEntry, retryEntry } from "@/lib/data/outbox";
import type { QdrUse, SyncStatus } from "@/lib/ledger/data";

/** Saved on the server / waiting on this computer / refused by the server (with the reason). */
export function SyncBadge({ status, error, id }: { status: SyncStatus; error?: string; id?: string }) {
  if (status === "saved") return <Badge tone="green">Saved</Badge>;
  if (status === "waiting") return <Badge tone="sky">Waiting to sync</Badge>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Badge tone="red">Not saved</Badge>
      <span className="text-xs text-red-800">{error}</span>
      {id && (
        <button
          type="button"
          className="text-xs font-medium text-brand-700 underline"
          onClick={() => void retryEntry(id)}
        >
          Try again
        </button>
      )}
      {id && (
        <button
          type="button"
          className="text-xs font-medium text-slate-700 underline"
          onClick={() => {
            if (window.confirm("Remove this entry from this computer? It was never saved. Re-type it if needed.")) {
              void discardEntry(id);
            }
          }}
        >
          Discard
        </button>
      )}
    </span>
  );
}

export function DuplicateBadge() {
  return <Badge tone="red">Duplicate Q.DR#</Badge>;
}

/** Shown before saving when the Q.DR# is already on another entry. */
export function DuplicateWarning({
  qdrNumber,
  uses,
  onConfirm,
  onCancel,
}: {
  qdrNumber: string;
  uses: QdrUse[];
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Alert tone="warning">
      <p className="font-medium">Q.DR# {qdrNumber} is already used:</p>
      <ul className="mb-2 list-disc pl-5">
        {uses.map((use, i) => (
          <li key={i}>
            {ENTRY_TYPE_LABELS[use.type]} on {use.date}
          </li>
        ))}
      </ul>
      <p className="mb-2">
        Check the paper slip. If it really is a second entry with this number, save it anyway; it will be flagged.
      </p>
      <div className="flex gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Go back and fix
        </Button>
        <Button variant="danger" onClick={onConfirm}>
          Save anyway
        </Button>
      </div>
    </Alert>
  );
}

export function EntryForm({
  title,
  children,
  onSubmit,
  footer,
  banner,
  editing = false,
}: {
  title: string;
  children: ReactNode;
  onSubmit: () => void;
  footer?: ReactNode;
  /** Shown above the fields (e.g. the edit banner). */
  banner?: ReactNode;
  /** The form holds an edit of a saved entry: it is sent to the Admin instead of saved. */
  editing?: boolean;
}) {
  return (
    <form
      className="rounded-lg border border-slate-200 bg-white p-5"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <h2 className="mb-4 font-medium">{title}</h2>
      {banner && <div className="mb-4">{banner}</div>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{children}</div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button type="submit">{editing ? "Send edit for approval" : "Save entry"}</Button>
        <span className="text-xs text-slate-500">
          {editing ? "The Admin approves the change" : "Enter saves · to change a saved entry, use Edit or Void below"}
        </span>
        {footer}
      </div>
    </form>
  );
}

/** Computed result shown live while typing, e.g. "= 18 cu.m (28.8 t)". */
export function Computed({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-md bg-slate-50 px-3 py-2 text-sm">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="font-medium tabular-nums">{value}</div>
    </div>
  );
}
