"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { Alert, Button, PageHeader, Spinner, TextField } from "@/components/ui";
import { diffFields } from "@/lib/audit";
import { camelRow } from "@/lib/data/convert";
import { formatDateTime, formatValue, friendlyError } from "@/lib/format";
import { getSupabase } from "@/lib/supabase";

const PAGE_SIZE = 50;

interface AuditEntry {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  userName: string;
  at: string | null;
}

function toEntry(row: Record<string, unknown>): AuditEntry {
  const data = camelRow<AuditEntry>(row);
  return { ...data, before: data.before ?? null, after: data.after ?? null };
}

export default function AuditLogPage() {
  const { can } = useCurrentUser();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  // Pages by time: the next page starts just before the oldest entry already shown.
  const loadPage = useCallback(async (after: string | null) => {
    setLoading(true);
    try {
      let q = getSupabase().from("audit_logs").select("*").order("at", { ascending: false }).limit(PAGE_SIZE);
      if (after) q = q.lt("at", after);
      const { data, error: loadError } = await q;
      if (loadError) throw loadError;
      const rows = (data ?? []).map(toEntry);
      setEntries((previous) => [...(after ? previous : []), ...rows]);
      setCursor(rows.at(-1)?.at ?? after);
      setHasMore(rows.length === PAGE_SIZE);
      setError(null);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Data fetching on mount; state is set after the request completes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadPage(null);
  }, [loadPage]);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return entries;
    return entries.filter((e) =>
      [e.summary, e.action, e.userName, e.entityType, e.entityId].some((v) => v?.toLowerCase().includes(term)),
    );
  }, [entries, search]);

  if (!can("viewAuditLog")) return <Alert tone="error">You don&apos;t have access to the audit log.</Alert>;

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every change to users and records, who made it and when. Entries can never be edited or deleted."
      />
      <div className="space-y-4">
        <TextField
          label="Search loaded entries"
          placeholder="Name, action or description"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="max-w-sm"
        />
        {error && <Alert tone="error">{error}</Alert>}
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600 uppercase">
              <tr>
                <th className="px-4 py-2">When</th>
                <th className="px-4 py-2">Who</th>
                <th className="px-4 py-2">Action</th>
                <th className="px-4 py-2">Description</th>
                <th className="px-4 py-2">
                  <span className="sr-only">Details</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.map((entry) => {
                const changes = diffFields(entry.before, entry.after);
                const isOpen = expanded === entry.id;
                return (
                  <FragmentRow
                    key={entry.id}
                    entry={entry}
                    changes={changes}
                    open={isOpen}
                    onToggle={() => setExpanded(isOpen ? null : entry.id)}
                  />
                );
              })}
              {!loading && visible.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                    No entries.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {loading && <Spinner />}
        {!loading && hasMore && entries.length > 0 && (
          <Button variant="secondary" onClick={() => loadPage(cursor)}>
            Load older entries
          </Button>
        )}
      </div>
    </>
  );
}

function FragmentRow({
  entry,
  changes,
  open,
  onToggle,
}: {
  entry: AuditEntry;
  changes: ReturnType<typeof diffFields>;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <tr>
        <td className="px-4 py-2 whitespace-nowrap">{formatDateTime(entry.at)}</td>
        <td className="px-4 py-2">{entry.userName}</td>
        <td className="px-4 py-2 font-mono text-xs">{entry.action}</td>
        <td className="px-4 py-2">{entry.summary}</td>
        <td className="px-4 py-2 text-right">
          {changes.length > 0 && (
            <Button variant="ghost" onClick={onToggle} aria-expanded={open}>
              {open ? "Hide" : "Details"}
            </Button>
          )}
        </td>
      </tr>
      {open && (
        <tr className="bg-slate-50">
          <td colSpan={5} className="px-4 py-3">
            <table className="text-xs">
              <thead className="text-left text-slate-500">
                <tr>
                  <th className="pr-6 pb-1">Field</th>
                  <th className="pr-6 pb-1">Before</th>
                  <th className="pb-1">After</th>
                </tr>
              </thead>
              <tbody>
                {changes.map((change) => (
                  <tr key={change.field}>
                    <td className="pr-6 font-mono">{change.field}</td>
                    <td className="pr-6 text-red-700">{formatValue(change.before)}</td>
                    <td className="text-emerald-700">{formatValue(change.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </td>
        </tr>
      )}
    </>
  );
}
