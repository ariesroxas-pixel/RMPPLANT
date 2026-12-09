"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/components/AuthProvider";
import { Avatar } from "@/components/shell/Avatar";
import { APP_NAME, APP_TAGLINE, BigBenLogo } from "@/components/shell/Brand";
import { Icon } from "@/components/shell/icons";
import { Alert } from "@/components/ui";
import { friendlyError } from "@/lib/format";
import { roleLabels } from "@/lib/roles";
import { getSupabase } from "@/lib/supabase";
import { sendPasswordReset } from "@/lib/users";

interface QuickAccount {
  display_name: string;
  position: string;
  roles: string[];
  username: string;
}

const ACCOUNTS_KEY = "imbigben.loginAccounts";

function cachedAccounts(): QuickAccount[] {
  try {
    return JSON.parse(window.localStorage.getItem(ACCOUNTS_KEY) ?? "[]") as QuickAccount[];
  } catch {
    return [];
  }
}

/** Username (the part of the email before @) or a full email → the email to sign in with. */
async function emailFor(login: string): Promise<string | null> {
  const value = login.trim().toLowerCase();
  if (value.includes("@")) return value;
  const { data, error } = await getSupabase().rpc("login_email", { p_username: value });
  if (error) throw error;
  return (data as string | null) ?? null;
}

const inputClass =
  "block w-full rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-2.5 text-[15px] shadow-sm focus:border-brand-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-600/30";

export default function LoginPage() {
  const { state } = useAuth();
  const router = useRouter();
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [accounts, setAccounts] = useState<QuickAccount[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const loginId = useId();
  const passwordId = useId();

  useEffect(() => {
    if (state.status !== "signedOut" && state.status !== "loading") router.replace("/");
  }, [state.status, router]);

  useEffect(() => {
    // Shown from this computer's copy first (also offline), then refreshed from the server.
    let cancelled = false;
    void Promise.resolve().then(
      () => !cancelled && setAccounts((current) => (current.length ? current : cachedAccounts())),
    );
    getSupabase()
      .rpc("login_accounts")
      .then(({ data, error }) => {
        if (cancelled || error || !data) return;
        setAccounts(data as QuickAccount[]);
        try {
          window.localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(data));
        } catch {
          // Storage may be unavailable (private window); the list still shows.
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const email = await emailFor(login);
      if (!email) throw new Error("Wrong username or password.");
      const { error } = await getSupabase().auth.signInWithPassword({ email, password });
      if (error) throw error;
    } catch (err) {
      const text = friendlyError(err);
      setError(text === "Wrong email or password." ? "Wrong username or password." : text);
      setBusy(false);
    }
  }

  async function onForgotPassword() {
    setError(null);
    setNotice(null);
    if (!login.trim()) {
      setError("Type or select your username first, then click “Forgot your password?” again.");
      return;
    }
    try {
      const email = await emailFor(login);
      if (email) await sendPasswordReset(email);
      setNotice("If the account exists, a password reset email is on its way. You can also ask an admin to reset it.");
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  function pick(account: QuickAccount) {
    setLogin(account.username);
    setPassword("");
    setError(null);
    passwordRef.current?.focus();
  }

  return (
    <main className="flex flex-1 items-center justify-center bg-gradient-to-b from-brand-950 to-brand-800 px-4 py-10">
      <div className="w-full max-w-xl rounded-2xl bg-white px-6 py-8 shadow-2xl sm:px-10">
        <div className="flex flex-col items-center text-center">
          <BigBenLogo className="h-16 w-auto" />
          <h1 className="mt-4 text-2xl font-extrabold tracking-[0.12em] text-brand-900 uppercase">{APP_NAME}</h1>
          <p className="mt-1 text-xs font-medium tracking-[0.18em] text-slate-500 uppercase">{APP_TAGLINE}</p>
        </div>

        <form onSubmit={onSubmit} className="mt-7 space-y-4">
          {error && <Alert tone="error">{error}</Alert>}
          {notice && <Alert tone="success">{notice}</Alert>}
          <div>
            <label htmlFor={loginId} className="mb-1.5 block text-sm font-semibold text-slate-800">
              Username
            </label>
            <input
              id={loginId}
              className={inputClass}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              value={login}
              onChange={(e) => setLogin(e.target.value)}
              placeholder="e.g. aries.roxas (or your email)"
              required
              autoFocus
            />
          </div>
          <div>
            <label htmlFor={passwordId} className="mb-1.5 block text-sm font-semibold text-slate-800">
              Password
            </label>
            <div className="relative">
              <input
                id={passwordId}
                ref={passwordRef}
                className={`${inputClass} pr-11`}
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-500 hover:text-slate-800"
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                <Icon name={showPassword ? "eyeOff" : "eye"} />
              </button>
            </div>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-brand-800 py-3 text-base font-semibold text-white shadow hover:bg-brand-700 disabled:bg-slate-400"
          >
            {busy ? "Signing in…" : "Sign In"}
          </button>
          <p className="text-center text-sm text-slate-500">
            <button type="button" onClick={onForgotPassword} className="hover:text-slate-800 hover:underline">
              Forgot your password?
            </button>{" "}
            Ask an admin to reset it.
          </p>
        </form>

        {accounts.length > 0 && (
          <section className="mt-6" aria-labelledby="quick-select">
            <div className="flex items-center gap-3">
              <span className="h-px flex-1 bg-slate-200" />
              <h2 id="quick-select" className="text-xs font-medium tracking-[0.18em] text-slate-500 uppercase">
                Quick select account
              </h2>
              <span className="h-px flex-1 bg-slate-200" />
            </div>
            <ul className="mt-4 grid gap-3 sm:grid-cols-2">
              {accounts.map((account) => {
                const position = account.position || roleLabels(account.roles).join(" · ");
                const selected = login.trim().toLowerCase() === account.username;
                return (
                  <li key={account.username}>
                    <button
                      type="button"
                      onClick={() => pick(account)}
                      aria-pressed={selected}
                      className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                        selected
                          ? "border-brand-600 bg-brand-50 ring-1 ring-brand-600"
                          : "border-slate-200 bg-slate-50 hover:border-slate-300 hover:bg-slate-100"
                      }`}
                    >
                      <Avatar name={account.display_name} />
                      <span className="min-w-0 leading-tight">
                        <span className="block font-semibold text-slate-900">{account.display_name}</span>
                        <span className="block text-sm text-slate-500">{position}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        <p className="mt-6 text-center text-xs text-slate-400">
          The first sign-in on a computer needs internet. After that you stay signed in and can keep working offline.
        </p>
      </div>
    </main>
  );
}
