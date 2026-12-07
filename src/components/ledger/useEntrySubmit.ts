"use client";

import { useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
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

/**
 * Save flow shared by the entry screens: validate → warn about a duplicate Q.DR# → save
 * (to this computer at once; synced when online) → confirm and reset for the next slip.
 */
export function useEntrySubmit(onSaved: () => void) {
  const { actor } = useCurrentUser();
  const [problems, setProblems] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<{ built: Built; qdrNumber: string; uses: QdrUse[] } | null>(null);
  const [checking, setChecking] = useState(false);

  function commit(built: Built) {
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
    if ("qdrNumber" in built.entry) {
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
