"use client";

import { useEffect, useState } from "react";
import type { FieldEntry } from "../ledger/entries";
import { friendlyError } from "../format";
import { getSupabase, isPermanentRefusal, storedSessionUser } from "../supabase";
import { allItems, deleteItem, getItem, setItem } from "./cache";
import { notifyChanged } from "./live";

/**
 * The offline queue for field entries (deliveries, hauling, loader bucket forms).
 *
 * An entry is saved on this device first, then sent to Supabase by `record_entry`. The id is
 * made on the device, so sending the same entry twice (e.g. the connection dropped before the
 * answer arrived) still saves it once. Entries the server refuses stay here, marked
 * "Not saved", until the user discards them.
 */

export interface OutboxItem {
  id: string;
  userId: string;
  entry: FieldEntry;
  clientCreatedAt: string;
  /** "sent" entries are kept briefly so lists don't flicker before they reload from the server. */
  status: "waiting" | "rejected" | "sent";
  error?: string;
  sentAt?: string;
}

const KEEP_SENT_MS = 5 * 60_000;

type Listener = () => void;
const listeners = new Set<Listener>();
let flushing: Promise<void> | null = null;
let started = false;

function changed() {
  for (const listener of listeners) listener();
}

/** The user with a usable session right now (null offline once the token has expired). */
async function sessionUserId(): Promise<string | null> {
  try {
    // getSession can wait a long time offline (supabase-js retries the token refresh).
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000));
    const session = getSupabase()
      .auth.getSession()
      .then(({ data }) => data.session?.user.id ?? null);
    return await Promise.race([session, timeout]);
  } catch {
    return null;
  }
}

/** The signed-in user, including one working offline on a saved session. */
async function currentUserId(): Promise<string | null> {
  return (await sessionUserId()) ?? storedSessionUser()?.id ?? null;
}

/** Queues an entry and tries to send it straight away. Returns the entry's id. */
export async function enqueueEntry(userId: string, entry: FieldEntry): Promise<string> {
  const item: OutboxItem = {
    id: crypto.randomUUID(),
    userId,
    entry,
    clientCreatedAt: new Date().toISOString(),
    status: "waiting",
  };
  await setItem("outbox", item.id, item);
  changed();
  void flushOutbox();
  return item.id;
}

/** Sends a "Not saved" entry again (e.g. after the master data it needed was fixed). */
export async function retryEntry(id: string): Promise<void> {
  const item = await getItem<OutboxItem>("outbox", id);
  if (!item || item.status !== "rejected") return;
  await setItem("outbox", id, { ...item, status: "waiting", error: undefined });
  changed();
  void flushOutbox();
}

/** Entries of this user still waiting to be sent (to warn before signing out). */
export async function waitingCount(userId: string): Promise<number> {
  const all = await allItems<OutboxItem>("outbox");
  return all.filter((i) => i.userId === userId && i.status === "waiting").length;
}

export async function discardEntry(id: string): Promise<void> {
  await deleteItem("outbox", id);
  changed();
}

/** Sends waiting entries of the signed-in user, oldest first. Stops at the first connection problem. */
export function flushOutbox(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    try {
      const userId = await sessionUserId();
      if (!userId) return;
      const all = await allItems<OutboxItem>("outbox");
      for (const old of all) {
        if (old.status === "sent" && Date.now() - Date.parse(old.sentAt ?? "") > KEEP_SENT_MS) {
          await deleteItem("outbox", old.id);
        }
      }
      const items = all
        .filter((i) => i.userId === userId && i.status === "waiting")
        .sort((a, b) => a.clientCreatedAt.localeCompare(b.clientCreatedAt));
      let sent = 0;
      for (const item of items) {
        // Someone else may have signed in on this computer meanwhile: never send one user's
        // entries under another user's login.
        if ((await sessionUserId()) !== item.userId) break;
        const { error, status } = await getSupabase().rpc("record_entry", {
          p_id: item.id,
          p_entry: item.entry,
          p_client_created_at: item.clientCreatedAt,
        });
        if (error && !isPermanentRefusal(error, status)) break;
        // Re-read: another tab may have sent it, or the user discarded it, meanwhile.
        const current = await getItem<OutboxItem>("outbox", item.id);
        if (error) {
          if (current?.status === "waiting") {
            await setItem("outbox", item.id, { ...current, status: "rejected", error: friendlyError(error) });
          }
        } else {
          if (current) {
            await setItem("outbox", item.id, { ...current, status: "sent", sentAt: new Date().toISOString() });
          }
          sent += 1;
        }
        changed();
      }
      if (sent > 0) void notifyChanged("ledger");
    } catch {
      // Network failure before any answer: try again later.
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

/** Starts sending queued entries now, when the connection returns, and every 30 seconds. */
export function startOutbox(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  // Ask the browser not to clear this site's storage when the disk runs low.
  void navigator.storage?.persist?.().catch(() => undefined);
  void flushOutbox();
  window.addEventListener("online", () => void flushOutbox());
  setInterval(() => {
    if (navigator.onLine) void flushOutbox();
  }, 30_000);
}

/**
 * Queued entries (waiting and refused) of `userId`, oldest first. Pass `undefined` for the
 * signed-in user.
 */
export function useOutbox(userId?: string | null): OutboxItem[] {
  const [items, setItems] = useState<OutboxItem[]>([]);
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      void Promise.all([allItems<OutboxItem>("outbox"), userId === undefined ? currentUserId() : userId]).then(
        ([all, uid]) => {
          if (cancelled) return;
          setItems(
            all.filter((i) => i.userId === uid).sort((a, b) => a.clientCreatedAt.localeCompare(b.clientCreatedAt)),
          );
        },
      );
    load();
    listeners.add(load);
    return () => {
      cancelled = true;
      listeners.delete(load);
    };
  }, [userId]);
  return items;
}
