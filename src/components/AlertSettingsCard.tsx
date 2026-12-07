"use client";

import { useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { Alert, Badge, Button, Card, Checkbox, Spinner, TextField } from "@/components/ui";
import {
  isConfigured,
  parseRecipients,
  saveAlertSettings,
  sendTestEmail,
  useAlertSettings,
  useRecentAlerts,
  type AlertSettings,
} from "@/lib/alerts/alerts";
import { formatDateTime, friendlyError } from "@/lib/format";
import { todayInManila } from "@/lib/ledger/data";
import { useOnline } from "@/lib/useOnline";

export function AlertSettingsCard() {
  const settings = useAlertSettings();
  const alerts = useRecentAlerts();
  if (!settings) return <Spinner />;
  // The form keeps its own edits; `saved` is the latest stored version (for audit and test emails).
  return <AlertForm saved={settings} alerts={alerts} />;
}

function AlertForm({ saved, alerts }: { saved: AlertSettings; alerts: ReturnType<typeof useRecentAlerts> }) {
  const [initial] = useState(saved);
  const { actor } = useCurrentUser();
  const online = useOnline();
  const [form, setForm] = useState({ ...initial, sendAfterHour: String(initial.sendAfterHour) });
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (field: keyof typeof form) => (value: string | boolean) => setForm((f) => ({ ...f, [field]: value }));

  function parsed(): AlertSettings | string {
    const hour = Number(form.sendAfterHour);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) return "Send-after hour must be 0–23.";
    const { valid, invalid } = parseRecipients(form.recipients);
    if (invalid.length) return `Not an email address: ${invalid.join(", ")}`;
    const next = {
      enabled: form.enabled,
      serviceId: form.serviceId.trim(),
      templateId: form.templateId.trim(),
      publicKey: form.publicKey.trim(),
      recipients: valid.join(", "),
      sendAfterHour: hour,
    };
    if (next.enabled && !isConfigured(next))
      return "Fill in the EmailJS IDs, public key and at least one recipient to turn alerts on.";
    return next;
  }

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      setMessage({ tone: "success", text: success });
    } catch (err) {
      setMessage({ tone: "error", text: friendlyError(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Email alerts (daily digest)">
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          Once a day, the first time Aries, Erwin or another Manager / Inventory Controller opens the dashboard after
          the hour below, one email lists negative stock, low stock, duplicate Q.DR#, late syncs and adjustments waiting
          for approval. Nothing is sent on days with nothing to report.
        </p>
        <details className="rounded-md bg-slate-50 p-3 text-sm">
          <summary className="cursor-pointer font-medium">How to set up EmailJS (free)</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>
              Create a free account at emailjs.com and add an Email Service (e.g. your Gmail). Copy its Service ID.
            </li>
            <li>
              Create an Email Template. Set <strong>To Email</strong> to <code>{"{{to_email}}"}</code>,{" "}
              <strong>Subject</strong> to <code>{"{{subject}}"}</code> and the content to <code>{"{{message}}"}</code>.
              Copy its Template ID.
            </li>
            <li>In Account → General, copy the Public Key.</li>
            <li>
              Paste the three values below, add recipients, tick &quot;Send daily alerts&quot;, save, then send a test
              email.
            </li>
          </ol>
        </details>
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        <div className="grid gap-3 sm:grid-cols-3">
          <TextField
            label="EmailJS Service ID"
            value={form.serviceId}
            onChange={(e) => set("serviceId")(e.target.value)}
          />
          <TextField
            label="EmailJS Template ID"
            value={form.templateId}
            onChange={(e) => set("templateId")(e.target.value)}
          />
          <TextField
            label="EmailJS Public Key"
            value={form.publicKey}
            onChange={(e) => set("publicKey")(e.target.value)}
          />
          <TextField
            label="Send to"
            value={form.recipients}
            onChange={(e) => set("recipients")(e.target.value)}
            hint="Email addresses, separated by commas"
            className="sm:col-span-2"
          />
          <TextField
            label="Send after (hour, 0–23)"
            inputMode="numeric"
            value={form.sendAfterHour}
            onChange={(e) => set("sendAfterHour")(e.target.value)}
          />
        </div>
        <Checkbox label="Send daily alerts" checked={form.enabled} onChange={(e) => set("enabled")(e.target.checked)} />
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={!online || busy}
            onClick={() => {
              const next = parsed();
              if (typeof next === "string") return setMessage({ tone: "error", text: next });
              void run(() => saveAlertSettings(actor, next, saved), "Alert settings saved.");
            }}
          >
            Save alert settings
          </Button>
          <Button
            variant="secondary"
            disabled={!online || busy || !isConfigured(saved)}
            title={isConfigured(saved) ? undefined : "Save the EmailJS details first"}
            onClick={() =>
              void run(() => sendTestEmail(actor, saved, todayInManila()), `Test email sent to ${saved.recipients}.`)
            }
          >
            Send test email
          </Button>
        </div>
        {alerts && alerts.length > 0 && (
          <DataTable
            caption="Recent alert emails"
            rows={alerts}
            rowKey={(a) => a.id}
            columns={[
              { header: "When", cell: (a) => formatDateTime(a.createdAt), className: "whitespace-nowrap" },
              { header: "Email", cell: (a) => a.subject },
              { header: "Sent by", cell: (a) => a.createdByName },
              {
                header: "Result",
                cell: (a) =>
                  a.status === "sent" ? (
                    <Badge tone="green">Sent</Badge>
                  ) : a.status === "failed" ? (
                    <span>
                      <Badge tone="red">Failed</Badge> <span className="text-xs text-slate-500">{a.error}</span>
                    </span>
                  ) : (
                    <Badge tone="sky">Sending</Badge>
                  ),
              },
            ]}
          />
        )}
      </div>
    </Card>
  );
}
