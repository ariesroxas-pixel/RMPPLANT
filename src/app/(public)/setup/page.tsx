"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/components/AuthProvider";
import { Alert, Button, Checkbox, Spinner, TextField } from "@/components/ui";
import { friendlyError } from "@/lib/format";
import { getSupabase } from "@/lib/supabase";
import { ROLES, ROLE_INFO, type Role } from "@/lib/roles";
import { MIN_PASSWORD_LENGTH, bootstrapFirstAdmin, setupNeeded } from "@/lib/users";

type SetupStatus = "checking" | "needed" | "done" | "error";

/** First-run setup: creates the first Admin. Closed for good once an Admin exists. */
export default function SetupPage() {
  const { state } = useAuth();
  const router = useRouter();
  const [status, setStatus] = useState<SetupStatus>("checking");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [position, setPosition] = useState("");
  const [extraRoles, setExtraRoles] = useState<Role[]>(["manager"]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setupNeeded()
      .then((needed) => setStatus(needed ? "needed" : "done"))
      .catch(() => setStatus("error"));
  }, []);

  useEffect(() => {
    if (state.status === "signedIn") router.replace("/");
  }, [state.status, router]);

  const signedInWithoutProfile = state.status === "noProfile";

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!signedInWithoutProfile && password.length < MIN_PASSWORD_LENGTH) {
      setError(`Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    setBusy(true);
    try {
      if (!signedInWithoutProfile) {
        const { data, error } = await getSupabase().auth.signUp({ email: email.trim().toLowerCase(), password });
        if (error) throw error;
        if (!data.session) {
          throw new Error(
            "The account was created but needs email confirmation. Turn off “Confirm email” in Supabase " +
              "(Authentication → Sign In / Providers → Email), then sign in and open this page again.",
          );
        }
      }
      await bootstrapFirstAdmin({ displayName: name, position, roles: extraRoles });
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  }

  const toggleRole = (role: Role, checked: boolean) =>
    setExtraRoles((roles) => (checked ? [...roles, role] : roles.filter((r) => r !== role)));

  return (
    <main className="flex flex-1 items-center justify-center px-4 py-10">
      <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6">
        <h1 className="mb-1 text-xl font-semibold">First-run setup</h1>
        {status === "checking" && <Spinner label="Checking…" />}
        {status === "error" && (
          <Alert tone="error">Can&apos;t reach the server. Setup needs an internet connection.</Alert>
        )}
        {status === "done" && (
          <div className="space-y-4">
            <Alert tone="info">Setup is already complete. Ask an administrator for an account.</Alert>
            <Link href="/login/" className="text-sm font-medium text-brand-700 underline">
              Go to sign in
            </Link>
          </div>
        )}
        {status === "needed" && (
          <form onSubmit={onSubmit} className="space-y-4">
            <p className="text-sm text-slate-600">
              Create the first administrator account. Everyone else is then added from <strong>Users</strong>.
            </p>
            {error && <Alert tone="error">{error}</Alert>}
            <TextField label="Full name" value={name} onChange={(e) => setName(e.target.value)} required />
            <TextField label="Position" value={position} onChange={(e) => setPosition(e.target.value)} />
            {signedInWithoutProfile ? (
              <Alert tone="info">Signed in as {state.user.email}.</Alert>
            ) : (
              <>
                <TextField
                  label="Email"
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
                <TextField
                  label="Password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  hint={`At least ${MIN_PASSWORD_LENGTH} characters`}
                  required
                />
              </>
            )}
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium text-slate-700">Roles (Admin is always included)</legend>
              {ROLES.filter((role) => role !== "admin").map((role) => (
                <Checkbox
                  key={role}
                  label={ROLE_INFO[role].label}
                  description={ROLE_INFO[role].description}
                  checked={extraRoles.includes(role)}
                  onChange={(e) => toggleRole(role, e.target.checked)}
                />
              ))}
            </fieldset>
            <Button type="submit" disabled={busy} className="w-full">
              {busy ? "Creating…" : "Create administrator"}
            </Button>
          </form>
        )}
      </div>
    </main>
  );
}
