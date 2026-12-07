import type { AuditActor } from "./audit";
import { camelRow } from "./data/convert";
import { notifyChanged } from "./data/live";
import { type Role } from "./roles";
import { AppError, createDetachedClient, getSupabase, rpc } from "./supabase";

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  position: string;
  roles: Role[];
  active: boolean;
  mustChangePassword: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export type EditableUserFields = Pick<UserProfile, "displayName" | "position" | "roles" | "active">;

export const MIN_PASSWORD_LENGTH = 8;

/** Builds a profile from a `profiles` row (snake_case or camelCase keys). */
export function toUserProfile(row: Record<string, unknown>): UserProfile {
  const data = camelRow<Record<string, unknown>>(row);
  return {
    uid: String(data.id ?? data.uid ?? ""),
    displayName: String(data.displayName ?? ""),
    email: String(data.email ?? ""),
    position: String(data.position ?? ""),
    roles: (Array.isArray(data.roles) ? data.roles : []) as Role[],
    active: data.active === true,
    mustChangePassword: data.mustChangePassword === true,
    createdAt: data.createdAt as string | undefined,
    updatedAt: data.updatedAt as string | undefined,
  };
}

export async function loadProfiles(): Promise<UserProfile[]> {
  const { data, error } = await getSupabase().from("profiles").select("*").order("display_name");
  if (error) throw new AppError(error.message, error.code);
  return (data ?? []).map(toUserProfile);
}

/**
 * Creates the login with a separate client that keeps no session, so the Admin stays signed in.
 * Needs "Confirm email" turned off in Supabase Auth (the Admin hands over the temporary password).
 */
async function createAuthAccount(email: string, password: string): Promise<string> {
  const { data, error } = await createDetachedClient().auth.signUp({ email, password });
  if (error) throw error;
  // When the email is already registered Supabase returns a user with no identities.
  if (!data.user || (data.user.identities && data.user.identities.length === 0)) {
    throw new AppError("That email address already has an account.");
  }
  return data.user.id;
}

export interface NewUserInput extends EditableUserFields {
  email: string;
  temporaryPassword: string;
}

/** Admin: creates the login and the user record. The user must change the password at first sign-in. */
export async function createUser(_actor: AuditActor, input: NewUserInput): Promise<string> {
  const email = input.email.trim().toLowerCase();
  const uid = await createAuthAccount(email, input.temporaryPassword);
  await rpc("admin_create_profile", {
    p_user_id: uid,
    p_display_name: input.displayName.trim(),
    p_position: input.position.trim(),
    p_roles: input.roles,
    p_active: input.active,
  });
  await notifyChanged("profiles");
  return uid;
}

/** Admin: updates name, position, roles or active status. */
export async function updateUser(_actor: AuditActor, before: UserProfile, changes: EditableUserFields): Promise<void> {
  await rpc("admin_update_profile", {
    p_user_id: before.uid,
    p_display_name: changes.displayName.trim(),
    p_position: changes.position.trim(),
    p_roles: changes.roles,
    p_active: changes.active,
  });
  await notifyChanged("profiles");
}

/** Signed-in user: replaces their password and clears the temporary-password flag. */
export async function changeOwnPassword(newPassword: string): Promise<void> {
  const { error } = await getSupabase().auth.updateUser({ password: newPassword });
  if (error) throw error;
  await rpc("mark_password_changed");
  await notifyChanged("profiles");
}

/** Sends a password-reset email; the link opens the reset-password page. */
export async function sendPasswordReset(email: string): Promise<void> {
  const redirectTo = `${window.location.origin}/reset-password/`;
  const { error } = await getSupabase().auth.resetPasswordForEmail(email.trim().toLowerCase(), { redirectTo });
  if (error) throw error;
}

export async function setupNeeded(): Promise<boolean> {
  return rpc<boolean>("setup_needed");
}

/** First-run setup: the signed-in user becomes the first Admin. */
export async function bootstrapFirstAdmin(details: {
  displayName: string;
  position: string;
  roles: Role[];
}): Promise<void> {
  await rpc("bootstrap_first_admin", {
    p_display_name: details.displayName.trim(),
    p_position: details.position.trim(),
    p_roles: details.roles,
  });
  await notifyChanged("profiles");
}
