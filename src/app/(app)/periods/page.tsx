"use client";

import Link from "next/link";
import { useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { Alert, Badge, Button, Card, Dialog, PageHeader, Spinner } from "@/components/ui";
import { formatDateTime, friendlyError } from "@/lib/format";
import {
  applyEntries,
  monthEnd,
  monthLabel,
  monthStart,
  monthsBetween,
  negativeStock,
  nextClosableMonth,
  reopenableMonth,
  type Balances,
  type Month,
} from "@/lib/inventory/balances";
import {
  balancesBefore,
  closePeriod,
  loadEntriesBetween,
  reopenPeriod,
  useAdjustmentRequests,
  useFirstActivityMonth,
  usePeriods,
  type PeriodDoc,
} from "@/lib/inventory/data";
import { buildMur, MUR_TITLES, type MurKind, type MurNames } from "@/lib/inventory/mur";
import { fillMurTemplate, murFileName, MUR_TEMPLATE } from "@/lib/inventory/murExcel";
import { todayInManila, useMasters, type Masters } from "@/lib/ledger/data";
import { downloadFile } from "@/lib/master/excel";
import { formatQty } from "@/lib/master/form";
import { useCompanySettings } from "@/lib/billing/data";
import { useOnline } from "@/lib/useOnline";

function namesFrom(masters: Masters): MurNames {
  const names = <T extends { name: string }>(map: Map<string, T>) => new Map([...map].map(([k, v]) => [k, v.name]));
  return {
    suppliers: names(masters.suppliers),
    operators: names(masters.operators),
    haulers: names(masters.haulers),
    mixes: names(masters.mixes),
    requestingUnits: names(masters.requestingUnits),
  };
}

interface ClosingPreview {
  month: Month;
  balances: Balances;
  entryCount: number;
  negative: { materialCode: string; balance: number }[];
}

export default function PeriodsPage() {
  const { can, actor } = useCurrentUser();
  const online = useOnline();
  const masters = useMasters();
  const { periods, error } = usePeriods();
  const firstMonth = useFirstActivityMonth();
  const { requests } = useAdjustmentRequests();
  const currentMonth = todayInManila().slice(0, 7);
  const settings = useCompanySettings();
  const siteLocation = settings?.siteLocation ?? "";
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error" | "info"; text: string } | null>(null);
  const [preview, setPreview] = useState<ClosingPreview | null>(null);

  if (!can("closePeriods") && !can("viewInventory"))
    return <Alert tone="error">You don&apos;t have access to this page.</Alert>;
  if (!periods || firstMonth === undefined || !masters.ready) return <Spinner />;

  const byMonth = new Map(periods.map((p) => [p.month, p]));
  const months = firstMonth ? monthsBetween(firstMonth, currentMonth).reverse() : [];
  const closable = nextClosableMonth(firstMonth, periods, currentMonth);
  const reopenable = reopenableMonth(periods);
  const pendingRequests = (requests ?? []).filter((r) => r.status === "pending").length;

  async function withBusy(label: string, action: () => Promise<void>) {
    setBusy(label);
    setMessage(null);
    try {
      await action();
    } catch (err) {
      setMessage({ tone: "error", text: friendlyError(err) });
    } finally {
      setBusy(null);
    }
  }

  async function monthData(month: Month) {
    const [before, entries] = await Promise.all([
      balancesBefore(month, periods!),
      loadEntriesBetween(monthStart(month), monthEnd(month)),
    ]);
    return { before, entries };
  }

  const startClose = (month: Month) =>
    withBusy(`close-${month}`, async () => {
      const { before, entries } = await monthData(month);
      setPreview({
        month,
        balances: applyEntries(before, entries),
        entryCount: entries.length,
        negative: negativeStock(before, entries),
      });
    });

  const exportMur = (month: Month, kind: MurKind) =>
    withBusy(`mur-${month}-${kind}`, async () => {
      const { before, entries } = await monthData(month);
      const data = buildMur(kind, month, [...masters.materials.values()], before, entries, namesFrom(masters));
      if (data.blocks.length === 0) {
        setMessage({ tone: "info", text: `No materials are set to appear on the ${MUR_TITLES[kind]}.` });
        return;
      }
      const template = await (await fetch(MUR_TEMPLATE[kind])).arrayBuffer();
      downloadFile(await fillMurTemplate(template, data, { siteLocation }), murFileName(data));
    });

  const statusCell = (month: Month, period: PeriodDoc | undefined) => {
    if (period?.status === "closed") {
      return (
        <>
          <Badge tone="green">Closed</Badge>
          <div className="text-xs text-slate-500">
            {period.closedByName} · {formatDateTime(period.closedAt)} · {period.entryCount} entries
          </div>
        </>
      );
    }
    return (
      <>
        <Badge tone={month === currentMonth ? "sky" : "slate"}>
          {month === currentMonth ? "Current month" : "Open"}
        </Badge>
        {period?.reopenedByName && (
          <div className="text-xs text-slate-500">
            Reopened by {period.reopenedByName} · {formatDateTime(period.reopenedAt)}
          </div>
        )}
      </>
    );
  };

  return (
    <>
      <PageHeader
        title="Period closing & MUR"
        description="Close each month once its entries are complete: its balances are saved and it is locked against new entries. Download the Material Utilization Reports for any month."
      />
      <div className="space-y-6">
        {!online && <Alert tone="warning">Closing months and downloading reports need an internet connection.</Alert>}
        {error && <Alert tone="error">{error}</Alert>}
        {message && <Alert tone={message.tone}>{message.text}</Alert>}

        <p className="text-sm text-slate-600">
          Site location on the MUR: <span className="font-medium">{siteLocation || "not set"}</span>
          {can("manageSettings") && (
            <>
              {" "}
              (change it in{" "}
              <Link href="/settings/" className="text-brand-700 underline">
                Company settings
              </Link>
              )
            </>
          )}
        </p>

        <Card title="Months">
          {months.length === 0 ? (
            <p className="text-sm text-slate-600">No entries yet.</p>
          ) : (
            <DataTable
              caption="Months"
              rows={months}
              rowKey={(m) => m}
              columns={[
                { header: "Month", cell: (m) => <span className="font-medium">{monthLabel(m)}</span> },
                { header: "Status", cell: (m) => statusCell(m, byMonth.get(m)) },
                {
                  header: "Material Utilization Reports",
                  cell: (m) => (
                    <span className="flex flex-wrap gap-2">
                      {(["boulders", "rca", "aggregates"] as const).map((kind) => (
                        <Button
                          key={kind}
                          variant="secondary"
                          disabled={!online || busy !== null}
                          onClick={() => exportMur(m, kind)}
                        >
                          {busy === `mur-${m}-${kind}`
                            ? "Preparing…"
                            : kind === "rca"
                              ? "RCA"
                              : kind[0].toUpperCase() + kind.slice(1)}
                        </Button>
                      ))}
                    </span>
                  ),
                },
                {
                  header: "",
                  className: "whitespace-nowrap text-right",
                  cell: (m) =>
                    m === closable && can("closePeriods") ? (
                      <Button disabled={!online || busy !== null} onClick={() => startClose(m)}>
                        {busy === `close-${m}` ? "Checking…" : "Close month…"}
                      </Button>
                    ) : m === reopenable && can("approveAdjustments") ? (
                      <Button
                        variant="ghost"
                        disabled={!online || busy !== null}
                        onClick={() =>
                          withBusy(`reopen-${m}`, async () => {
                            await reopenPeriod(actor, m);
                            setMessage({
                              tone: "success",
                              text: `${monthLabel(m)} reopened. Entries can be added again.`,
                            });
                          })
                        }
                      >
                        Reopen
                      </Button>
                    ) : null,
                },
              ]}
            />
          )}
          <p className="mt-3 text-xs text-slate-500">
            Months are closed in order, after they end. Only the most recently closed month can be reopened (Manager or
            Admin). Reports for open months are drafts: they change if entries are added.
          </p>
        </Card>
      </div>

      <Dialog
        open={preview !== null}
        title={preview ? `Close ${monthLabel(preview.month)}` : ""}
        onClose={() => setPreview(null)}
      >
        {preview && (
          <div className="space-y-4">
            <Alert tone="warning">
              Before closing, make sure Carmela and Alberto&apos;s computers are online so any entries typed offline
              have synced. After closing, entries dated in {monthLabel(preview.month)} are refused until the month is
              reopened.
            </Alert>
            {pendingRequests > 0 && (
              <Alert tone="info">
                {pendingRequests} adjustment request{pendingRequests === 1 ? " is" : "s are"} still waiting for
                approval. Approvals are dated today, so they won&apos;t change this month.
              </Alert>
            )}
            {preview.negative.length > 0 && (
              <Alert tone="error">
                Negative closing balance:{" "}
                {preview.negative
                  .map(
                    (n) => `${masters.materials.get(n.materialCode)?.name ?? n.materialCode} ${formatQty(n.balance)}`,
                  )
                  .join(", ")}
                . Consider a survey adjustment first.
              </Alert>
            )}
            <DataTable
              caption="Closing balances"
              rows={Object.entries(preview.balances).sort(([a], [b]) => a.localeCompare(b))}
              rowKey={([code]) => code}
              columns={[
                { header: "Material", cell: ([code]) => masters.materials.get(code)?.name ?? code },
                { header: "Closing balance (cu.m)", numeric: true, cell: ([, qty]) => formatQty(qty) },
              ]}
            />
            <p className="text-sm text-slate-600">{preview.entryCount} entries in this month.</p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setPreview(null)}>
                Cancel
              </Button>
              <Button
                onClick={() => {
                  const p = preview;
                  setPreview(null);
                  void withBusy(`close-${p.month}`, async () => {
                    await closePeriod(actor, p.month, p.balances, p.entryCount);
                    setMessage({ tone: "success", text: `${monthLabel(p.month)} closed.` });
                  });
                }}
              >
                Close {monthLabel(preview.month)}
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </>
  );
}
