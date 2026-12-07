import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";

// NEXT_PUBLIC_* values must be referenced literally so Next.js can inline them at build time.
const URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

/** True when the app is wired to the local development Supabase (npm run supabase:start). */
export const usingLocalSupabase = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(URL);

let client: SupabaseClient | null = null;

/**
 * The Supabase client. The session is kept in the browser, so a user who signed in once
 * stays signed in (also offline).
 */
export function getSupabase(): SupabaseClient {
  if (client) return client;
  if (!URL || !ANON_KEY) {
    throw new Error(
      "Supabase is not configured. Copy .env.example to .env.local and set NEXT_PUBLIC_SUPABASE_URL and " +
        "NEXT_PUBLIC_SUPABASE_ANON_KEY.",
    );
  }
  client = createClient(URL, ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    realtime: { params: { eventsPerSecond: 10 } },
  });
  return client;
}

/** A separate client that never stores a session (used to create other users' logins). */
export function createDetachedClient(): SupabaseClient {
  return createClient(URL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "cp-detached" },
  });
}

/**
 * The user of the session saved in this browser, even when its access token has expired.
 * Offline, supabase-js can't refresh an expired token and reports no session, but the saved
 * session is still there; the app keeps working offline as that user (the server checks every
 * entry once the connection is back and the token has been refreshed).
 */
export function storedSessionUser(): User | null {
  try {
    const key = (getSupabase().auth as unknown as { storageKey?: string }).storageKey;
    const raw = key ? window.localStorage.getItem(key) : null;
    const user = raw ? (JSON.parse(raw) as { user?: User }).user : undefined;
    return user?.id ? user : null;
  } catch {
    return null;
  }
}

export function supabaseLabel(): string {
  if (!URL) return "not configured";
  if (usingLocalSupabase) return `${URL} (local)`;
  return URL.replace(/^https?:\/\//, "");
}

export class AppError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** True for failures that mean "no connection" (worth retrying later), not "refused". */
export function isNetworkError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  const message = error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error);
  return /fetch failed|failed to fetch|networkerror|network request failed|load failed|timeout|aborted/i.test(message);
}

/**
 * For the offline queue: true when the server definitely refused the entry itself (bad data, no
 * permission), so sending it again can't help. Anything else (no connection, server or gateway
 * errors, rate limits, an expired or missing login) is worth retrying later.
 */
export function isPermanentRefusal(error: { code?: string; message?: string }, status: number): boolean {
  if (isNetworkError(error)) return false;
  const code = error.code ?? "";
  if (/^PGRST[03]/.test(code) || /^(40|53|57|58|08)/.test(code)) return false;
  return status >= 400 && status < 500 && ![401, 408, 425, 429].includes(status);
}

/** Calls a database function and throws an AppError with a readable message when it fails. */
export async function rpc<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw new AppError(error.message, error.code);
  return data as T;
}
