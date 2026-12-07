"use client";

import type { AuditActor } from "../audit";
import { camelRow, snakeRow } from "../data/convert";
import { notifyChanged, useLive } from "../data/live";
import { getSupabase, rpc } from "../supabase";

/**
 * Email alerts through EmailJS (free plan: ~200 emails/month), sent from the browser
 * so no server code is needed. One digest per day at most.
 *
 * EmailJS template: set "To Email" to {{to_email}}, "Subject" to {{subject}} and the body
 * to {{message}}.
 */

export const EMAILJS_ENDPOINT = "https://api.emailjs.com/api/v1.0/email/send";

export interface AlertSettings {
  enabled: boolean;
  serviceId: string;
  templateId: string;
  publicKey: string;
  /** Comma-separated email addresses. */
  recipients: string;
  /** The digest is sent the first time someone opens the dashboard at or after this hour (Manila). */
  sendAfterHour: number;
}

export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  enabled: false,
  serviceId: "",
  templateId: "",
  publicKey: "",
  recipients: "",
  sendAfterHour: 7,
};

export function isConfigured(s: AlertSettings): boolean {
  return Boolean(s.serviceId && s.templateId && s.publicKey && s.recipients.trim());
}

export function parseRecipients(text: string): { valid: string[]; invalid: string[] } {
  const parts = text
    .split(/[,;\s]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const isEmail = (e: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
  return { valid: parts.filter(isEmail), invalid: parts.filter((p) => !isEmail(p)) };
}

async function loadAlertSettings(): Promise<AlertSettings> {
  const { data, error } = await getSupabase().from("alert_settings").select("*").maybeSingle();
  if (error) throw error;
  if (!data) return DEFAULT_ALERT_SETTINGS;
  const row = camelRow<Record<string, unknown>>(data);
  const settings = { ...DEFAULT_ALERT_SETTINGS };
  for (const key of Object.keys(DEFAULT_ALERT_SETTINGS) as (keyof AlertSettings)[]) {
    if (row[key] !== undefined && row[key] !== null) (settings as Record<string, unknown>)[key] = row[key];
  }
  return settings;
}

export function useAlertSettings(enabled = true): AlertSettings | null {
  const live = useLive("alertSettings", ["alert_settings"], loadAlertSettings, enabled);
  if (live.data === null && live.error) return DEFAULT_ALERT_SETTINGS;
  return live.data;
}

export async function saveAlertSettings(_actor: AuditActor, settings: AlertSettings, _before: AlertSettings) {
  await rpc("save_alert_settings", { p: snakeRow(settings) });
  await notifyChanged("alert_settings");
}

async function sendEmail(settings: AlertSettings, subject: string, message: string): Promise<void> {
  const response = await fetch(EMAILJS_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      service_id: settings.serviceId,
      template_id: settings.templateId,
      user_id: settings.publicKey,
      template_params: { to_email: parseRecipients(settings.recipients).valid.join(", "), subject, message },
    }),
  });
  if (!response.ok) {
    throw new Error(`EmailJS answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }
}

async function recordAndSend(
  actor: AuditActor,
  settings: AlertSettings,
  id: string,
  kind: "digest" | "test",
  date: string,
  subject: string,
  message: string,
): Promise<"sent" | "already-sent"> {
  void actor;
  // Only one computer gets to create today's digest; the others see it exists.
  const created = await rpc<boolean>("create_alert", {
    p_id: id,
    p_kind: kind,
    p_date: date,
    p_subject: subject,
    p_message: message,
    p_recipients: settings.recipients,
  });
  await notifyChanged("alerts");
  if (!created) return "already-sent";
  try {
    await sendEmail(settings, subject, message);
    await rpc("finish_alert", { p_id: id, p_status: "sent", p_error: "" });
    return "sent";
  } catch (err) {
    await rpc("finish_alert", {
      p_id: id,
      p_status: "failed",
      p_error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
    }).catch(() => undefined);
    throw err;
  } finally {
    void notifyChanged("alerts");
  }
}

export function sendDigest(actor: AuditActor, settings: AlertSettings, date: string, subject: string, message: string) {
  return recordAndSend(actor, settings, `digest-${date}`, "digest", date, subject, message);
}

export function sendTestEmail(actor: AuditActor, settings: AlertSettings, date: string) {
  return recordAndSend(
    actor,
    settings,
    `test-${date}-${Date.now()}`,
    "test",
    date,
    "CP Inventory test email",
    `This is a test from CP Inventory, sent by ${actor.name}. Daily alerts will arrive at these addresses.`,
  );
}

export interface AlertRecord {
  id: string;
  kind: "digest" | "test";
  date: string;
  subject: string;
  status: "sending" | "sent" | "failed";
  error: string;
  createdByName: string;
  createdAt: string | null;
}

async function loadRecentAlerts(): Promise<AlertRecord[]> {
  const { data, error } = await getSupabase()
    .from("alerts")
    .select("id, kind, date, subject, status, error, created_by_name, created_at")
    .order("created_at", { ascending: false })
    .limit(10);
  if (error) throw error;
  return (data ?? []).map((row) => camelRow<AlertRecord>(row));
}

export function useRecentAlerts(enabled = true): AlertRecord[] | null {
  const live = useLive("recentAlerts", ["alerts"], loadRecentAlerts, enabled);
  if (live.data === null && live.error) return [];
  return live.data;
}
