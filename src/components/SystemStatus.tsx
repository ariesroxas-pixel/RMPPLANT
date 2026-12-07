"use client";

import { useEffect, useState } from "react";
import { flushOutbox, useOutbox } from "@/lib/data/outbox";
import { getSupabase, supabaseLabel } from "@/lib/supabase";
import { useOnline } from "@/lib/useOnline";
import { Button } from "./ui";

type Check = "checking" | "ok" | "unreachable";

/** Database connection and this computer's queue of entries waiting to sync. */
export function SystemStatus() {
  const online = useOnline();
  const queued = useOutbox();
  const [check, setCheck] = useState<Check>("checking");
  const waiting = queued.filter((i) => i.status === "waiting").length;
  const rejected = queued.filter((i) => i.status === "rejected").length;

  useEffect(() => {
    let cancelled = false;
    getSupabase()
      .from("periods")
      .select("month", { head: true, count: "exact" })
      .then(({ error }) => !cancelled && setCheck(error ? "unreachable" : "ok"));
    return () => {
      cancelled = true;
    };
  }, [online]);

  return (
    <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1 text-sm">
      <dt className="text-slate-500">Database</dt>
      <dd className="font-mono break-all">{supabaseLabel()}</dd>
      <dt className="text-slate-500">Connection</dt>
      <dd>
        {check === "checking" && "Checking…"}
        {check === "ok" && "Connected"}
        {check === "unreachable" && <span className="text-amber-800">Not reachable — working from this computer</span>}
      </dd>
      <dt className="text-slate-500">This computer</dt>
      <dd className="flex flex-wrap items-center gap-2">
        {waiting === 0 && rejected === 0 && "All entries synced"}
        {waiting > 0 && `${waiting} entr${waiting === 1 ? "y" : "ies"} waiting to sync`}
        {rejected > 0 && <span className="text-red-800">{rejected} not saved (see the entry lists)</span>}
        {waiting > 0 && online && (
          <Button variant="ghost" onClick={() => void flushOutbox()}>
            Sync now
          </Button>
        )}
      </dd>
    </dl>
  );
}
