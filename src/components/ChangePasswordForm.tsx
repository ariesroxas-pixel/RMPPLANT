"use client";

import { useState, type FormEvent } from "react";
import { friendlyError } from "@/lib/format";
import { MIN_PASSWORD_LENGTH, changeOwnPassword } from "@/lib/users";
import { useAuth, useCurrentUser } from "./AuthProvider";
import { Alert, Button, TextField } from "./ui";

/** Shown at first sign-in, until the user replaces the temporary password from the admin. */
export function ChangePasswordForm() {
  const { signOut } = useAuth();
  const { profile } = useCurrentUser();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Use at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("The two passwords don't match.");
      return;
    }
    setSaving(true);
    try {
      await changeOwnPassword(password);
    } catch (err) {
      setError(friendlyError(err));
      setSaving(false);
    }
  }

  return (
    <main className="flex flex-1 items-center justify-center px-4 py-10">
      <form onSubmit={onSubmit} className="w-full max-w-sm space-y-4 rounded-lg border border-slate-200 bg-white p-6">
        <div>
          <h1 className="text-lg font-semibold">Set your password</h1>
          <p className="text-sm text-slate-600">
            Welcome, {profile.displayName}. Replace the temporary password from your administrator before continuing.
          </p>
        </div>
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
        <div className="flex items-center justify-between">
          <Button variant="ghost" onClick={() => signOut()}>
            Sign out
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Saving…" : "Save password"}
          </Button>
        </div>
      </form>
    </main>
  );
}
