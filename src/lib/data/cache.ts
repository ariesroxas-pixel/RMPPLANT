/**
 * A small key-value store in the browser's IndexedDB: the last data loaded from Supabase is kept
 * here so the app still shows it offline, and the offline queue of field entries lives here too.
 * Falls back to memory when IndexedDB isn't available (e.g. some private windows).
 */

const DB_NAME = "cp-inventory";
const STORES = ["cache", "outbox"] as const;
export type StoreName = (typeof STORES)[number];

let dbPromise: Promise<IDBDatabase | null> | null = null;
const memory = new Map<string, unknown>();

function open(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        for (const name of STORES)
          if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

/**
 * Runs one request. Resolves when the transaction has finished (so a write is on disk), or with
 * `undefined` when IndexedDB isn't available. Rejects when IndexedDB is there but the request fails
 * (e.g. the disk is full), so callers that must not lose data can tell the user.
 */
function run<T>(
  store: StoreName,
  mode: IDBTransactionMode,
  action: (s: IDBObjectStore) => IDBRequest,
): Promise<{ value: T } | undefined> {
  return open().then(
    (db) =>
      new Promise<{ value: T } | undefined>((resolve, reject) => {
        if (!db) return resolve(undefined);
        try {
          const tx = db.transaction(store, mode);
          const request = action(tx.objectStore(store));
          tx.oncomplete = () => resolve({ value: request.result as T });
          tx.onerror = () => reject(tx.error ?? request.error ?? new Error("Couldn't save on this device."));
          tx.onabort = () => reject(tx.error ?? new Error("Couldn't save on this device."));
        } catch (err) {
          reject(err);
        }
      }),
  );
}

// The memory copy is used only when IndexedDB isn't available at all.

export async function getItem<T>(store: StoreName, key: string): Promise<T | undefined> {
  const result = await run<T>(store, "readonly", (s) => s.get(key)).catch(() => ({ value: undefined }));
  return result ? (result.value ?? undefined) : (memory.get(`${store}:${key}`) as T | undefined);
}

/** Saves a value. Cached query results may fail silently; outbox writes reject on failure. */
export async function setItem(store: StoreName, key: string, value: unknown): Promise<void> {
  try {
    const result = await run(store, "readwrite", (s) => s.put(value, key));
    if (!result) memory.set(`${store}:${key}`, value);
  } catch (err) {
    if (store === "outbox") throw err;
  }
}

export async function deleteItem(store: StoreName, key: string): Promise<void> {
  memory.delete(`${store}:${key}`);
  await run(store, "readwrite", (s) => s.delete(key)).catch(() => undefined);
}

export async function allItems<T>(store: StoreName): Promise<T[]> {
  const result = await run<T[]>(store, "readonly", (s) => s.getAll()).catch(() => ({ value: [] as T[] }));
  if (result) return result.value ?? [];
  return [...memory.entries()].filter(([k]) => k.startsWith(`${store}:`)).map(([, v]) => v as T);
}

/** Removes every cached query (used when the user changes so the next user doesn't see stale data). */
export async function clearStore(store: StoreName): Promise<void> {
  for (const key of [...memory.keys()]) if (key.startsWith(`${store}:`)) memory.delete(key);
  await run(store, "readwrite", (s) => s.clear()).catch(() => undefined);
}

/** True when a memory-only copy is in use (entries would be lost when the tab closes). */
export async function deviceStorageAvailable(): Promise<boolean> {
  return (await open()) !== null;
}
