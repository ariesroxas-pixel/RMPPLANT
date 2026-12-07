"use client";

import type { User } from "@supabase/supabase-js";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { AuditActor } from "@/lib/audit";
import { clearStore, getItem, setItem } from "@/lib/data/cache";
import { onTableChange } from "@/lib/data/live";
import { waitingCount } from "@/lib/data/outbox";
import { can, type Capability } from "@/lib/roles";
import { getSupabase, isNetworkError, storedSessionUser } from "@/lib/supabase";
import { toUserProfile, type UserProfile } from "@/lib/users";

export type AuthState =
  | { status: "loading" }
  | { status: "signedOut" }
  /** Signed in but no user record exists (e.g. before first-run setup). */
  | { status: "noProfile"; user: User }
  | { status: "inactive"; user: User; profile: UserProfile }
  | { status: "signedIn"; user: User; profile: UserProfile };

interface AuthContextValue {
  state: AuthState;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * The device's copy of loaded data belongs to one user. When a different user (or nobody) is
 * signed in, it's wiped first, so nobody sees data cached for someone else's roles.
 */
async function claimCache(userId: string | null): Promise<void> {
  const owner = await getItem<string | null>("cache", "owner");
  if (owner === userId) return;
  await clearStore("cache");
  if (userId) await setItem("cache", "owner", userId);
}

function stateFor(user: User, profile: UserProfile | null): AuthState {
  if (!profile) return { status: "noProfile", user };
  return profile.active ? { status: "signedIn", user, profile } : { status: "inactive", user, profile };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading" });

  useEffect(() => {
    const supabase = getSupabase();
    // undefined = not known yet, null = signed out.
    let currentUser: User | null | undefined = undefined;
    let stopProfile: (() => void) | null = null;
    let cancelled = false;

    // The profile is re-read when it changes, so role changes and deactivation apply at once.
    // The last copy is kept on the device so a signed-in user can keep working offline.
    const loadProfile = async (user: User) => {
      const cacheKey = `profile:${user.id}`;
      // Offline, requests wait for supabase-js to refresh the token: show the saved copy now.
      if (!navigator.onLine) {
        const cached = await getItem<UserProfile | null>("cache", cacheKey);
        if (cached && !cancelled && currentUser?.id === user.id) setState(stateFor(user, cached));
      }
      try {
        const { data, error } = await supabase.from("profiles").select("*").eq("id", user.id).maybeSingle();
        if (error) throw error;
        if (cancelled || currentUser?.id !== user.id) return;
        const profile = data ? toUserProfile(data) : null;
        void setItem("cache", cacheKey, profile);
        setState(stateFor(user, profile));
      } catch (err) {
        if (cancelled || currentUser?.id !== user.id) return;
        const cached = await getItem<UserProfile | null>("cache", cacheKey);
        // Offline (or the server is unreachable): use the copy saved on this device.
        if (cached !== undefined && (isNetworkError(err) || cached)) setState(stateFor(user, cached));
        else setState({ status: "noProfile", user });
      }
    };

    const onUser = (user: User | null) => {
      if (currentUser !== undefined && (user?.id ?? null) === (currentUser?.id ?? null)) return;
      stopProfile?.();
      stopProfile = null;
      currentUser = user;
      if (!user) {
        setState({ status: "signedOut" });
        void claimCache(null);
        return;
      }
      setState({ status: "loading" });
      void claimCache(user.id).then(() => loadProfile(user));
      const reload = () => loadProfile(user);
      const stopChanges = onTableChange(["profiles"], reload);
      // Also re-check when the connection returns and every minute, in case a change was missed.
      window.addEventListener("online", reload);
      const timer = setInterval(() => navigator.onLine && reload(), 60_000);
      stopProfile = () => {
        stopChanges();
        window.removeEventListener("online", reload);
        clearInterval(timer);
      };
    };

    // Offline, getSession can wait a long time while supabase-js retries refreshing an expired
    // token. Use the saved session at once (offline) or after a few seconds (server unreachable).
    const adoptSavedSession = () => {
      if (cancelled || currentUser !== undefined) return;
      const saved = storedSessionUser();
      if (saved) onUser(saved);
    };
    if (!navigator.onLine) adoptSavedSession();
    const savedTimer = setTimeout(adoptSavedSession, 8000);

    void supabase.auth
      .getSession()
      .catch((error: unknown) => ({ data: { session: null }, error }))
      .then(({ data, error }) => {
        clearTimeout(savedTimer);
        if (cancelled) return;
        // Offline with an expired token, supabase-js reports no session although one is saved:
        // keep working as that user instead of sending them to a sign-in page they can't use.
        const offlineUser = !data.session && (error || !navigator.onLine) ? storedSessionUser() : null;
        onUser(data.session?.user ?? offlineUser);
      });
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      // Called synchronously inside the auth lock: defer the work.
      setTimeout(() => {
        if (cancelled) return;
        if (event === "SIGNED_OUT") onUser(null);
        else if (session?.user) onUser(session.user);
      }, 0);
    });

    return () => {
      cancelled = true;
      clearTimeout(savedTimer);
      stopProfile?.();
      data.subscription.unsubscribe();
    };
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      signOut: async () => {
        const userId = state.status === "loading" || state.status === "signedOut" ? null : state.user.id;
        const waiting = userId ? await waitingCount(userId) : 0;
        if (
          waiting > 0 &&
          !window.confirm(
            `${waiting} ${waiting === 1 ? "entry is" : "entries are"} still waiting to sync from this computer. ` +
              "They are sent only while you are signed in here. Sign out anyway?",
          )
        ) {
          return;
        }
        // "local" works offline too; the server session simply expires.
        await getSupabase().auth.signOut({ scope: "local" });
        await claimCache(null);
      },
    }),
    [state],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside <AuthProvider>");
  return value;
}

/** For pages inside the signed-in area, where a profile is guaranteed. */
export function useCurrentUser(): { profile: UserProfile; actor: AuditActor; can: (c: Capability) => boolean } {
  const { state } = useAuth();
  if (state.status !== "signedIn") throw new Error("useCurrentUser requires a signed-in user");
  const { profile } = state;
  return {
    profile,
    actor: { uid: profile.uid, name: profile.displayName },
    can: (capability) => can(profile, capability),
  };
}
