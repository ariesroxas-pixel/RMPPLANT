"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { Alert, Card, Spinner } from "@/components/ui";
import { isConfigured, sendDigest, useAlertSettings, useRecentAlerts } from "@/lib/alerts/alerts";
import { TIME_ZONE, friendlyError } from "@/lib/format";
import { lateSyncs, reversedEntryIds } from "@/lib/inventory/balances";
import { useAdjustmentRequests } from "@/lib/inventory/data";
import { useStock } from "@/lib/inventory/useStock";
import { todayInManila } from "@/lib/ledger/data";
import { duplicateQdrNumbers } from "@/lib/ledger/entries";
import { plain, useCollection } from "@/lib/master/data";
import { formatQty } from "@/lib/master/form";
import { materialSchema } from "@/lib/master/schemas";
import { digestHasContent, digestMessage, type DigestInput } from "@/lib/reports/reports";
import { useOnline } from "@/lib/useOnline";

function hourInManila(): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: TIME_ZONE }).format(new Date()),
  );
}

/** Today's issues for the inventory leads, and the once-a-day email digest. */
export function TodaysAlerts() {
  const { actor } = useCurrentUser();
  const online = useOnline();
  const stock = useStock();
  const materialsState = useCollection("materials", "code");
  const { requests } = useAdjustmentRequests();
  const settings = useAlertSettings();
  const recent = useRecentAlerts();
  const today = todayInManila();
  const attempted = useRef(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const digest: DigestInput | null = useMemo(() => {
    if (!stock.ready || !materialsState.records || !requests) return null;
    const materials = materialsState.records.map((r) => materialSchema.parse(plain(r.data)));
    const name = (code: string) => materials.find((m) => m.code === code)?.name ?? code;
    const reversed = reversedEntryIds(stock.rows);
    return {
      date: today,
      negative: stock.negative.map((n) => ({ name: name(n.materialCode), balance: n.balance, since: n.date })),
      low: materials
        .filter((m) => m.active && m.reorderPoint > 0)
        .map((m) => ({ name: m.name, onHand: stock.balances[m.code] ?? 0, reorderPoint: m.reorderPoint }))
        .filter((m) => m.onHand >= 0 && m.onHand <= m.reorderPoint),
      // A voided (reversed) delivery doesn't count: an approved edit re-records the same Q.DR#.
      duplicates: [...duplicateQdrNumbers(stock.rows.filter((r) => !reversed.has(r.id)).map((r) => r.entry))],
      lateSyncs: lateSyncs(stock.rows).length,
      pendingApprovals: requests.filter((r) => r.status === "pending").length,
    };
  }, [stock, materialsState.records, requests, today]);

  const todaysDigest = recent?.find((a) => a.id === `digest-${today}`);

  useEffect(() => {
    if (attempted.current || !digest || !settings || !recent || !online) return;
    if (!settings.enabled || !isConfigured(settings) || hourInManila() < settings.sendAfterHour) return;
    if (todaysDigest || !digestHasContent(digest)) return;
    attempted.current = true;
    const { subject, message } = digestMessage(digest);
    sendDigest(actor, settings, today, subject, message).catch((err) => setSendError(friendlyError(err)));
  }, [digest, settings, recent, online, todaysDigest, actor, today]);

  return (
    <Card title="Today's alerts">
      {!digest ? (
        <Spinner />
      ) : !digestHasContent(digest) ? (
        <p className="text-sm text-slate-600">All clear: nothing needs attention.</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {digest.negative.map((n) => (
            <li key={`n-${n.name}`} className="text-red-800">
              <strong>Negative stock:</strong> {n.name} at {formatQty(n.balance)} cu.m (since {n.since})
            </li>
          ))}
          {digest.low.map((l) => (
            <li key={`l-${l.name}`}>
              <strong>Low stock:</strong> {l.name} {formatQty(l.onHand)} cu.m (reorder at {formatQty(l.reorderPoint)})
            </li>
          ))}
          {digest.duplicates.map((q) => (
            <li key={`d-${q}`} className="text-red-800">
              <strong>Duplicate Q.DR#:</strong> {q}
            </li>
          ))}
          {digest.lateSyncs > 0 && (
            <li>
              <strong>Late syncs:</strong> {digest.lateSyncs} entr{digest.lateSyncs === 1 ? "y" : "ies"}
            </li>
          )}
          {digest.pendingApprovals > 0 && (
            <li>
              <strong>Waiting for approval:</strong>{" "}
              <Link href="/adjustments/" className="text-brand-700 underline">
                {digest.pendingApprovals} adjustment request{digest.pendingApprovals === 1 ? "" : "s"}
              </Link>
            </li>
          )}
        </ul>
      )}
      <p className="mt-3 text-xs text-slate-500">
        {!settings?.enabled
          ? "Email alerts are off (Company settings)."
          : todaysDigest
            ? `Today's email ${todaysDigest.status === "sent" ? "was sent" : todaysDigest.status === "failed" ? "failed" : "is being sent"} by ${todaysDigest.createdByName}.`
            : `Today's email goes out after ${settings.sendAfterHour}:00 if there is anything to report.`}
      </p>
      {sendError && (
        <div className="mt-2">
          <Alert tone="error">Couldn&apos;t send today&apos;s email: {sendError}</Alert>
        </div>
      )}
    </Card>
  );
}
