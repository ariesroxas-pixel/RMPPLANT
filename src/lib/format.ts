export const TIME_ZONE = "Asia/Manila";

const dateTimeFormat = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: TIME_ZONE,
});

export function formatDateTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : dateTimeFormat.format(date);
}

export function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Turns Supabase errors into messages a user can act on. */
export function friendlyError(error: unknown): string {
  const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
  const message =
    typeof error === "object" && error && "message" in error ? String((error as { message: unknown }).message) : "";
  if (/invalid login credentials|invalid_credentials/i.test(message) || code === "invalid_credentials")
    return "Wrong email or password.";
  if (/already (been )?registered|user_already_exists|email_exists/i.test(message + code))
    return "That email address already has an account.";
  if (/weak_password|password should be/i.test(message + code))
    return "The password is too weak. Use at least 8 characters.";
  if (/rate limit|too many|over_request_rate_limit|over_email_send_rate_limit/i.test(message + code))
    return "Too many attempts. Wait a few minutes and try again.";
  if (/failed to fetch|fetch failed|networkerror|load failed|network request failed/i.test(message))
    return "Can't reach the server. Check the internet connection and try again.";
  if (/jwt expired|refresh token/i.test(message)) return "Your sign-in has expired. Sign out and sign in again.";
  if (code === "42501") return message || "You don't have permission to do that.";
  if (/row-level security|permission denied/i.test(message)) return "You don't have permission to do that.";
  if (message) return message;
  return "Something went wrong. Please try again.";
}
