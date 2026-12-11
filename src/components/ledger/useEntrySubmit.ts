"use client";

import { useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { requestEdit } from "@/lib/corrections/data";
import { friendlyError } from "@/lib/format";
import { findQdrUses, saveEntry, type QdrUse } from "@/lib/ledger/data";
import { EntryError, type FieldEntry } from "@/lib/ledger/entries";
import type { z } from "zod";

export class FormProblems extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join(" "));
  }
}

/** Parses form values with a schema, throwing FormProblems with readable messages. */
export function parseOrThrow<T>(schema: z.ZodType<T>, values: unknown): T {
  const result = schema.safeParse(values);
  if (!result.success) throw new FormProblems([...new Set(result.error.issues.map((i) => i.message))]);
  return result.data;
}

export interface Built {
  entry: FieldEntry;
  /** One line for the "Saved: …" confirmation. */
  summary: string;
}

/** A saved entry being edited: the corrected entry is sent to the Admin instead of saved. */
export interface EditTarget {
  ids: string[];
  /** What is being edited, e.g. "Delivery Q.DR# 123 (2026-12-01)". */
  summary: string;
  notes: string;
  /** The original Q.DR#: keeping it is not a duplicate. */
  qdrNumber?: string;
  /** Called once the request is sent (leave edit mode). */
  done: () => void;
}

/**
 * Save flow shared by the entry screens: validate → warn about a duplicate Q.DR# → save
 * (to this computer at once; synced when online) → confirm and reset for the next slip.
 */
export function useEntrySubmit(onSaved: () => void, edit: EditTarget | null = null) {
  const { actor } = useCurrentUser();
  const [problems, setProblems] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<{ built: Built; qdrNumber: string; uses: QdrUse[] } | null>(null);
  const [checking, setChecking] = useState(false);

  function commit(built: Built) {
    if (edit) {
      if (!edit.notes.trim()) {
        setDuplicate(null);
        setProblems(["Give the reason for the edit."]);
        return;
      }
      requestEdit(edit.ids, [built.entry], edit.summary, edit.notes.trim()).then(
        () => {
          setDuplicate(null);
          setProblems([]);
          setNotice(`Edit of ${edit.summary} sent to the Admin for approval: ${built.summary}`);
          edit.done();
          onSaved();
        },
        (err: unknown) => setProblems([`Not sent: ${friendlyError(err)}`]),
      );
      return;
    }
    saveEntry(actor, built.entry).then(
      () => {
        setDuplicate(null);
        setProblems([]);
        setNotice(`Saved: ${built.summary}`);
        onSaved();
      },
      (err: unknown) => setProblems([`Not saved: ${err instanceof Error ? err.message : String(err)}`]),
    );
  }

  async function submit(build: () => Built) {
    setProblems([]);
    setNotice(null);
    let built: Built;
    try {
      built = build();
    } catch (err) {
      if (err instanceof FormProblems) setProblems(err.problems);
      else if (err instanceof EntryError) setProblems([err.message]);
      else throw err;
      return;
    }
    if ("qdrNumber" in built.entry && !(edit && edit.qdrNumber === built.entry.qdrNumber)) {
      const qdrNumber = built.entry.qdrNumber;
      setChecking(true);
      const uses = await findQdrUses(qdrNumber, actor).catch(() => []);
      setChecking(false);
      if (uses.length > 0) {
        setDuplicate({ built, qdrNumber, uses });
        return;
      }
    }
    commit(built);
  }

  return {
    problems,
    notice,
    checking,
    duplicate,
    submit,
    confirmDuplicate: () => duplicate && commit(duplicate.built),
    cancelDuplicate: () => setDuplicate(null),
  };
}
