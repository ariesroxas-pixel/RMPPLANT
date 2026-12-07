"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/components/AuthProvider";
import { Alert, Button, TextField } from "@/components/ui";
import { friendlyError } from "@/lib/format";
import { getSupabase } from "@/lib/supabase";
import { sendPasswordReset } from "@/lib/users";

export default function LoginPage() {
  const { state } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (state.status !== "signedOut" && state.status !== "loading") router.replace("/");
  }, [state.status, router]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const { error } = await getSupabase().auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });
      if (error) throw error;
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  }

  async function onForgotPassword() {
    setError(null);
    setNotice(null);
    if (!email.trim()) {
      setError("Type your email address first, then click “Forgot password?” again.");
      return;
    }
    try {
      await sendPasswordReset(email);
      setNotice(`If ${email.trim()} has an account, a password reset email is on its way.`);
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  return (
    <main className="flex flex-1 items-center justify-center px-4 py-10">
      <form onSubmit={onSubmit} className="w-full max-w-sm space-y-4 rounded-lg border border-slate-200 bg-white p-6">
        <div>
          <h1 className="text-xl font-semibold">CP Inventory</h1>
          <p className="text-sm text-slate-600">Sign in to continue</p>
        </div>
        {error && <Alert tone="error">{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}
        <TextField
          label="Email"
          type="email"
          autoComplete="username"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          autoFocus
        />
        <TextField
          label="Password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <div className="flex items-center justify-between">
          <Button variant="ghost" onClick={onForgotPassword}>
            Forgot password?
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </Button>
        </div>
        <p className="text-xs text-slate-500">
          The first sign-in on a computer needs internet. After that you stay signed in and can keep working offline.
        </p>
      </form>
    </main>
  );
}
