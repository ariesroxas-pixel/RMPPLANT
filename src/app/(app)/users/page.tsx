"use client";

import { useState, type FormEvent } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { Alert, Badge, Button, Checkbox, Dialog, PageHeader, Spinner, TextField } from "@/components/ui";
import { useLive } from "@/lib/data/live";
import { friendlyError } from "@/lib/format";
import { ROLES, ROLE_INFO, roleLabels, type Role } from "@/lib/roles";
import { useOnline } from "@/lib/useOnline";
import {
  MIN_PASSWORD_LENGTH,
  createUser,
  loadProfiles,
  sendPasswordReset,
  updateUser,
  type EditableUserFields,
  type UserProfile,
} from "@/lib/users";

type DialogState = { kind: "closed" } | { kind: "create" } | { kind: "edit"; user: UserProfile };

export default function UsersPage() {
  const { profile, can } = useCurrentUser();
  const online = useOnline();
  const { data: users, error: loadError } = useLive("profiles", ["profiles"], loadProfiles);
  const [dialog, setDialog] = useState<DialogState>({ kind: "closed" });
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  if (!can("manageUsers")) return <Alert tone="error">Only administrators can manage users.</Alert>;

  async function onSendReset(user: UserProfile) {
    setMessage(null);
    try {
      await sendPasswordReset(user.email);
      setMessage({ tone: "success", text: `Password reset email sent to ${user.email}.` });
    } catch (err) {
      setMessage({ tone: "error", text: friendlyError(err) });
    }
  }

  return (
    <>
      <PageHeader
        title="Users"
        description="Who can sign in, and what each person can do."
        actions={
          <Button onClick={() => setDialog({ kind: "create" })} disabled={!online}>
            Add user
          </Button>
        }
      />
      <div className="space-y-4">
        {!online && <Alert tone="warning">User management needs an internet connection.</Alert>}
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {loadError && <Alert tone="error">{loadError}</Alert>}
        {!users && !loadError && <Spinner />}
        {users && (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-600 uppercase">
                <tr>
                  <th className="px-4 py-2">Name</th>
                  <th className="px-4 py-2">Position</th>
                  <th className="px-4 py-2">Roles</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((user) => (
                  <tr key={user.uid}>
                    <td className="px-4 py-2">
                      <div className="font-medium">{user.displayName}</div>
                      <div className="text-xs text-slate-500">{user.email}</div>
                    </td>
                    <td className="px-4 py-2">{user.position || "—"}</td>
                    <td className="px-4 py-2">{roleLabels(user.roles).join(", ")}</td>
                    <td className="px-4 py-2">
                      <div className="flex flex-wrap gap-1">
                        {user.active ? <Badge tone="green">Active</Badge> : <Badge tone="red">Deactivated</Badge>}
                        {user.mustChangePassword && <Badge tone="sky">Temporary password</Badge>}
                      </div>
                    </td>
                    <td className="px-4 py-2 text-right whitespace-nowrap">
                      <Button variant="ghost" onClick={() => onSendReset(user)} disabled={!online}>
                        Reset password
                      </Button>
                      <Button variant="secondary" onClick={() => setDialog({ kind: "edit", user })} disabled={!online}>
                        Edit
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Dialog
        open={dialog.kind !== "closed"}
        title={dialog.kind === "edit" ? `Edit ${dialog.user.displayName}` : "Add user"}
        onClose={() => setDialog({ kind: "closed" })}
      >
        {dialog.kind !== "closed" && (
          <UserForm
            key={dialog.kind === "edit" ? dialog.user.uid : "new"}
            existing={dialog.kind === "edit" ? dialog.user : null}
            isSelf={dialog.kind === "edit" && dialog.user.uid === profile.uid}
            onDone={(text) => {
              setDialog({ kind: "closed" });
              setMessage({ tone: "success", text });
            }}
            onCancel={() => setDialog({ kind: "closed" })}
          />
        )}
      </Dialog>
    </>
  );
}

function UserForm({
  existing,
  isSelf,
  onDone,
  onCancel,
}: {
  existing: UserProfile | null;
  isSelf: boolean;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const { actor } = useCurrentUser();
  const [fields, setFields] = useState<EditableUserFields>({
    displayName: existing?.displayName ?? "",
    position: existing?.position ?? "",
    roles: existing?.roles ?? ["staff"],
    active: existing?.active ?? true,
  });
  const [email, setEmail] = useState("");
  const [temporaryPassword, setTemporaryPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const toggleRole = (role: Role, checked: boolean) =>
    setFields((f) => ({ ...f, roles: checked ? [...f.roles, role] : f.roles.filter((r) => r !== role) }));

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (fields.roles.length === 0) {
      setError("Choose at least one role.");
      return;
    }
    if (!existing && temporaryPassword.length < MIN_PASSWORD_LENGTH) {
      setError(`The temporary password needs at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    setSaving(true);
    try {
      if (existing) {
        await updateUser(actor, existing, fields);
        onDone(`Saved changes to ${fields.displayName}.`);
      } else {
        await createUser(actor, { ...fields, email, temporaryPassword });
        onDone(
          `Created ${fields.displayName}. Give them the temporary password; they will be asked to change it at first sign-in.`,
        );
      }
    } catch (err) {
      setError(friendlyError(err));
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {error && <Alert tone="error">{error}</Alert>}
      <TextField
        label="Full name"
        value={fields.displayName}
        onChange={(e) => setFields({ ...fields, displayName: e.target.value })}
        required
      />
      <TextField
        label="Position"
        value={fields.position}
        onChange={(e) => setFields({ ...fields, position: e.target.value })}
      />
      {existing ? (
        <TextField label="Email" value={existing.email} disabled hint="Email addresses can't be changed." />
      ) : (
        <>
          <TextField label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <TextField
            label="Temporary password"
            type="text"
            autoComplete="off"
            value={temporaryPassword}
            onChange={(e) => setTemporaryPassword(e.target.value)}
            hint={`At least ${MIN_PASSWORD_LENGTH} characters. The user must change it at first sign-in.`}
            required
          />
        </>
      )}
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium text-slate-700">Roles</legend>
        {ROLES.map((role) => (
          <Checkbox
            key={role}
            label={ROLE_INFO[role].label}
            description={ROLE_INFO[role].description}
            checked={fields.roles.includes(role)}
            disabled={isSelf && role === "admin"}
            onChange={(e) => toggleRole(role, e.target.checked)}
          />
        ))}
      </fieldset>
      <Checkbox
        label="Active"
        description={
          isSelf ? "You can't deactivate your own account." : "Deactivated users can't see or change anything."
        }
        checked={fields.active}
        disabled={isSelf}
        onChange={(e) => setFields({ ...fields, active: e.target.checked })}
      />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving}>
          {saving ? "Saving…" : existing ? "Save changes" : "Create user"}
        </Button>
      </div>
    </form>
  );
}
