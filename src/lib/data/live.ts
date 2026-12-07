"use client";

import { useEffect, useRef, useState } from "react";
import { friendlyError } from "../format";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { getSupabase, isNetworkError } from "../supabase";
import { getItem, setItem } from "./cache";

/**
 * Live data from Supabase.
 * - The last result is kept in IndexedDB, so the screen fills at once and still works offline.
 * - Realtime change notices on the listed tables trigger a reload, so other users' changes
 *   appear without refreshing.
 * - Coming back online also triggers a reload.
 */

/** `immediate` is true for our own writes (reload now and report when done), false for change notices. */
type Listener = (immediate: boolean) => Promise<void> | void;
const tableListeners = new Map<string, Set<Listener>>();
let channelStarted = false;

function reloadAll(): void {
  for (const set of tableListeners.values()) for (const listener of set) void listener(false);
}

let channel: RealtimeChannel | null = null;
let rebuilding: Promise<void> | null = null;
let channelNumber = 0;

function openChannel(): void {
  channelNumber += 1;
  // True once a join failed or timed out (e.g. the page was opened offline, or the connection dropped).
  let troubled = false;
  channel = getSupabase()
    // A new name each time: the server must never confuse a new channel with one being closed.
    .channel(`db-changes-${channelNumber}`)
    .on("postgres_changes", { event: "*", schema: "public" }, (payload) => {
      for (const listener of tableListeners.get(payload.table) ?? []) void listener(false);
    })
    // The server starts sending changes a moment after the join ("Subscribed to PostgreSQL").
    // Anything changed in between would be missed, so reload once it is active.
    .on("system", {}, (payload: { extension?: string; status?: string }) => {
      if (payload?.extension === "postgres_changes" && payload.status === "ok") reloadAll();
    })
    .subscribe((status) => {
      if (status !== "SUBSCRIBED") {
        troubled = true;
        return;
      }
      // Joined after a failed attempt: start over with a clean channel (see below).
      if (troubled) void rebuildChannel();
    });
}

/**
 * After a failed join (page opened offline, connection dropped) the realtime client can join
 * twice, and the server closing the duplicate can also drop the live subscription. So once the
 * connection is back, the channel is replaced by a fresh one. Changes made while the
 * connection was down are not replayed, so every hook reloads too.
 */
function rebuildChannel(): Promise<void> {
  if (rebuilding) return rebuilding;
  rebuilding = (async () => {
    const old = channel;
    openChannel();
    reloadAll();
    try {
      if (old) await getSupabase().removeChannel(old);
    } catch {
      // already gone
    }
  })().finally(() => {
    rebuilding = null;
  });
  return rebuilding;
}

/** One realtime channel for the whole app; each table change notifies the hooks that use it. */
function ensureChannel(): void {
  if (channelStarted) return;
  channelStarted = true;
  // The Supabase client passes new sign-in tokens to the open channel by itself.
  openChannel();
}

/**
 * Tells every hook reading these tables to reload now (used right after our own writes) and
 * resolves once they have, so a success message never shows next to out-of-date lists.
 * Gives up waiting after 5 seconds (the reloads still finish in the background).
 */
export async function notifyChanged(...tables: string[]): Promise<void> {
  const listeners = new Set<Listener>();
  for (const table of tables) for (const listener of tableListeners.get(table) ?? []) listeners.add(listener);
  const reloads = Promise.all([...listeners].map((listener) => Promise.resolve(listener(true)).catch(() => undefined)));
  await Promise.race([reloads, new Promise((resolve) => setTimeout(resolve, 5000))]);
}

export function onTableChange(tables: string[], listener: Listener): () => void {
  ensureChannel();
  for (const table of tables) {
    if (!tableListeners.has(table)) tableListeners.set(table, new Set());
    tableListeners.get(table)!.add(listener);
  }
  return () => {
    for (const table of tables) tableListeners.get(table)?.delete(listener);
  };
}

export interface LiveState<T> {
  data: T | null;
  error: string | null;
  /** True while showing data saved earlier on this device (offline, or before the first reload). */
  fromCache: boolean;
}

/**
 * Runs `load` now and whenever one of `tables` changes. `key` names the result in the offline
 * cache and must change whenever the query changes. Pass `enabled = false` to skip.
 */
export function useLive<T>(key: string, tables: string[], load: () => Promise<T>, enabled = true): LiveState<T> {
  const [state, setState] = useState<LiveState<T>>({ data: null, error: null, fromCache: false });
  const loadRef = useRef(load);
  loadRef.current = load;
  const tablesKey = tables.join(",");

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let inflight: Promise<void> | null = null;
    let queued: Promise<void> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    setState({ data: null, error: null, fromCache: false });

    void getItem<T>("cache", key).then((cached) => {
      if (cancelled || cached === undefined) return;
      setState((s) => (s.data === null ? { data: cached, error: null, fromCache: true } : s));
    });

    // One load at a time; a request during a load queues exactly one more.
    const run = (): Promise<void> => {
      if (inflight) {
        queued ??= inflight.then(() => {
          queued = null;
          return cancelled ? undefined : run();
        });
        return queued;
      }
      inflight = (async () => {
        try {
          const data = await loadRef.current();
          if (cancelled) return;
          setState({ data, error: null, fromCache: false });
          void setItem("cache", key, data);
        } catch (err) {
          if (cancelled) return;
          if (isNetworkError(err)) setState((s) => ({ ...s, fromCache: s.data !== null }));
          else setState((s) => ({ data: s.data, error: friendlyError(err), fromCache: s.fromCache }));
        }
      })().finally(() => {
        inflight = null;
      });
      return inflight;
    };
    // Several change notices in a row (e.g. an import) cause one reload.
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void run(), 250);
    };

    void run();
    const unsubscribe = onTableChange(tablesKey.split(","), (immediate) => (immediate ? run() : schedule()));
    window.addEventListener("online", schedule);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      unsubscribe();
      window.removeEventListener("online", schedule);
    };
  }, [key, tablesKey, enabled]);

  return state;
}

/** Reads every row of a query in pages of 1,000 (the API's limit per request). */
export async function selectAll<T = Record<string, unknown>>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const pageSize = 1000;
  const rows: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < pageSize) return rows;
  }
}
