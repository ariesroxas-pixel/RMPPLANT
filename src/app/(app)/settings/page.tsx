"use client";

import { useState } from "react";
import { AlertSettingsCard } from "@/components/AlertSettingsCard";
import { useCurrentUser } from "@/components/AuthProvider";
import { Alert, Button, Card, Checkbox, PageHeader, Spinner, TextField } from "@/components/ui";
import { saveCompanySettings, useCompanySettings, type CompanySettings } from "@/lib/billing/data";
import { friendlyError } from "@/lib/format";
import { numberText, toNumber } from "@/lib/master/form";
import { useOnline } from "@/lib/useOnline";

export default function SettingsPage() {
  const { can } = useCurrentUser();
  const settings = useCompanySettings();
  if (!can("manageSettings")) return <Alert tone="error">Only administrators can change company settings.</Alert>;
  if (!settings) return <Spinner />;
  return (
    <>
      <SettingsForm saved={settings} />
      <div className="mt-6 max-w-3xl">
        <AlertSettingsCard />
      </div>
    </>
  );
}

function SettingsForm({ saved }: { saved: CompanySettings }) {
  const [initial] = useState(saved);
  const { actor } = useCurrentUser();
  const online = useOnline();
  const [form, setForm] = useState({ ...initial, vatRate: numberText(initial.vatRate) });
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (field: keyof typeof form) => (value: string | boolean) => setForm((f) => ({ ...f, [field]: value }));

  async function save() {
    const vatRate = toNumber(form.vatRate);
    if (!(vatRate >= 0 && vatRate <= 100)) {
      setMessage({ tone: "error", text: "VAT rate must be between 0 and 100." });
      return;
    }
    setSaving(true);
    try {
      const next: CompanySettings = {
        companyName: form.companyName.trim(),
        address: form.address.trim(),
        tin: form.tin.trim(),
        phone: form.phone.trim(),
        email: form.email.trim(),
        siteLocation: form.siteLocation.trim(),
        vatEnabled: form.vatEnabled,
        vatRate,
        invoiceFooter: form.invoiceFooter.trim(),
      };
      await saveCompanySettings(actor, next, saved);
      setMessage({ tone: "success", text: "Settings saved." });
    } catch (err) {
      setMessage({ tone: "error", text: friendlyError(err) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader title="Company settings" description="Printed on invoices, statements of account and the MUR." />
      <div className="max-w-3xl space-y-4">
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        <Card>
          <form
            className="grid gap-3 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <TextField
              label="Company name"
              value={form.companyName}
              onChange={(e) => set("companyName")(e.target.value)}
              className="sm:col-span-2"
            />
            <TextField
              label="Address"
              value={form.address}
              onChange={(e) => set("address")(e.target.value)}
              className="sm:col-span-2"
            />
            <TextField label="TIN" value={form.tin} onChange={(e) => set("tin")(e.target.value)} />
            <TextField label="Phone" value={form.phone} onChange={(e) => set("phone")(e.target.value)} />
            <TextField label="Email" value={form.email} onChange={(e) => set("email")(e.target.value)} />
            <TextField
              label="Site location"
              value={form.siteLocation}
              onChange={(e) => set("siteLocation")(e.target.value)}
              hint="Printed on the MUR"
            />
            <div className="sm:col-span-2">
              <Checkbox
                label="Add VAT to invoices"
                description="Prices are entered without VAT; when on, VAT is added to each new invoice."
                checked={form.vatEnabled}
                onChange={(e) => set("vatEnabled")(e.target.checked)}
              />
            </div>
            <TextField
              label="VAT rate (%)"
              inputMode="decimal"
              value={form.vatRate}
              onChange={(e) => set("vatRate")(e.target.value)}
              disabled={!form.vatEnabled}
            />
            <TextField
              label="Invoice footer"
              value={form.invoiceFooter}
              onChange={(e) => set("invoiceFooter")(e.target.value)}
              hint="e.g. payment instructions or bank details"
              className="sm:col-span-2"
            />
            <div className="sm:col-span-2">
              <Button type="submit" disabled={!online || saving}>
                {saving ? "Saving…" : "Save settings"}
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </>
  );
}
