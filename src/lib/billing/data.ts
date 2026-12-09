"use client";

import type { AuditActor } from "../audit";
import { camelRow, snakeRow } from "../data/convert";
import { notifyChanged, useLive } from "../data/live";
import { getSupabase, rpc } from "../supabase";

/** Company settings (billing itself was removed in v2; the module keeps its old path). */

// ---------- company settings ----------

export interface CompanySettings {
  companyName: string;
  address: string;
  tin: string;
  phone: string;
  email: string;
  siteLocation: string;
  vatEnabled: boolean;
  vatRate: number;
  invoiceFooter: string;
  /** Loader bucket form may take output in tonnes from the Mobile Automation system. */
  mobileAutomationEnabled: boolean;
}

export const DEFAULT_SETTINGS: CompanySettings = {
  companyName: "",
  address: "",
  tin: "",
  phone: "",
  email: "",
  siteLocation: "",
  vatEnabled: false,
  vatRate: 12,
  invoiceFooter: "",
  mobileAutomationEnabled: false,
};

async function loadCompanySettings(): Promise<CompanySettings> {
  const { data, error } = await getSupabase().from("company_settings").select("*").maybeSingle();
  if (error) throw error;
  if (!data) return DEFAULT_SETTINGS;
  const row = camelRow<Record<string, unknown>>(data);
  const settings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof CompanySettings)[]) {
    if (row[key] !== undefined && row[key] !== null) (settings as Record<string, unknown>)[key] = row[key];
  }
  settings.vatRate = Number(settings.vatRate);
  return settings;
}

export function useCompanySettings(): CompanySettings | null {
  const live = useLive("companySettings", ["company_settings"], loadCompanySettings);
  if (live.data === null && live.error) return DEFAULT_SETTINGS;
  return live.data;
}

export async function saveCompanySettings(_actor: AuditActor, settings: CompanySettings, _before: CompanySettings) {
  await rpc("save_company_settings", { p: snakeRow(settings) });
  await notifyChanged("company_settings");
}
