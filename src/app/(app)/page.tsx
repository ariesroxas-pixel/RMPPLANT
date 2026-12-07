"use client";

import { useCurrentUser } from "@/components/AuthProvider";
import { SystemStatus } from "@/components/SystemStatus";
import { TodaysAlerts } from "@/components/TodaysAlerts";
import { Card, PageHeader } from "@/components/ui";
import { ROLE_INFO, ROLES } from "@/lib/roles";

const PHASES = [
  { phase: "0", name: "Project setup", status: "done" },
  { phase: "1", name: "Login, roles, users, audit log", status: "done" },
  { phase: "2", name: "Master data and Excel import", status: "done" },
  { phase: "3", name: "Deliveries, hauling, loader bucket forms (offline)", status: "done" },
  { phase: "4", name: "Balances, adjustments, period closing, MUR exports", status: "done" },
  { phase: "5", name: "Sales orders, invoices, payments", status: "done" },
  { phase: "6", name: "Alerts and reports", status: "done" },
  { phase: "7", name: "Go-live (checklist ready; waiting for the Supabase project and data)", status: "next" },
] as const;

const STATUS_STYLE: Record<"done" | "next" | "planned", string> = {
  done: "bg-emerald-100 text-emerald-800",
  next: "bg-sky-100 text-sky-800",
  planned: "bg-slate-100 text-slate-600",
};

export default function Dashboard() {
  const { profile, can } = useCurrentUser();
  const myRoles = ROLES.filter((role) => profile.roles.includes(role));

  return (
    <>
      <PageHeader
        title={`Welcome, ${profile.displayName}`}
        description={profile.position || "Crushing plant inventory system"}
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Your roles">
          <ul className="space-y-2">
            {myRoles.map((role) => (
              <li key={role} className="text-sm">
                <span className="font-medium">{ROLE_INFO[role].label}</span>
                <span className="block text-slate-600">{ROLE_INFO[role].description}</span>
              </li>
            ))}
          </ul>
        </Card>
        {can("closePeriods") && (
          <div className="lg:col-span-2">
            <TodaysAlerts />
          </div>
        )}
        <Card title="System status">
          <SystemStatus />
        </Card>
        <div className="lg:col-span-2">
          <Card title="Build progress">
            <ol className="divide-y divide-slate-100">
              {PHASES.map(({ phase, name, status }) => (
                <li key={phase} className="flex items-center justify-between gap-4 py-2 text-sm">
                  <span>
                    <span className="mr-2 font-mono text-slate-500">Phase {phase}</span>
                    {name}
                  </span>
                  <span className={`rounded px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[status]}`}>{status}</span>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>
    </>
  );
}
