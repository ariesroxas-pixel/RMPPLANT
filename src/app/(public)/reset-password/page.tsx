"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/components/AuthProvider";
import { Alert, Button, Spinner, TextField } from "@/components/ui";
import { friendlyError } from "@/lib/format";
import { getSupabase } from "@/lib/supabase";
import { MIN_PASSWORD_LENGTH, changeOwnPassword } from "@/lib/users";

/** Opened from the password-reset email: the link signs the user in, then they pick a new password. */
export default function ResetPasswordPage() {
  const { state } = useAuth();
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Only a real reset link may change the password here. Read the link before Supabase consumes
  // it (this runs during the first render, before any effect); a signed-in user who merely opens
  // this page, or a used/expired link on a computer where someone is signed in, gets no form.
  const [fromLink] = useState(
    () =>
      typeof window !== "undefined" &&
      (/type=recovery/.test(window.location.hash) || /[?&]code=/.test(window.location.search)),
  );
  const [recovery, setRecovery] = useState(false);
  useEffect(() => {
    const { data } = getSupabase().auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") setRecovery(true);
    });
    return () => data.subscription.unsubscribe();
  }, []);
  const linkWorked = fromLink || recovery;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (password.length < MIN_PASSWORD_LENGTH) return setError(`Use at least ${MIN_PASSWORD_LENGTH} characters.`);
    if (password !== confirm) return setError("The two passwords don't match.");
    setBusy(true);
    try {
      await changeOwnPassword(password);
      router.replace("/");
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  }

  return (
    <main className="flex flex-1 items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm space-y-4 rounded-lg border border-slate-200 bg-white p-6">
        <h1 className="text-lg font-semibold">Choose a new password</h1>
        {state.status === "loading" && <Spinner label="Checking the reset link…" />}
        {(state.status === "signedOut" || (state.status !== "loading" && !linkWorked)) && (
          <>
            <Alert tone="error">This reset link has expired or was already used. Ask for a new one.</Alert>
            <Link href="/login/" className="text-sm font-medium text-brand-700 underline">
              Go to sign in
            </Link>
          </>
        )}
        {linkWorked && (state.status === "signedIn" || state.status === "inactive" || state.status === "noProfile") && (
          <form onSubmit={onSubmit} className="space-y-4">
            {error && <Alert tone="error">{error}</Alert>}
            <TextField
              label="New password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              hint={`At least ${MIN_PASSWORD_LENGTH} characters`}
              required
            />
            <TextField
              label="Confirm new password"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              required
            />
            <Button type="submit" disabled={busy} className="w-full">
              {busy ? "Saving…" : "Save password"}
            </Button>
          </form>
        )}
      </div>
    </main>
  );
}
