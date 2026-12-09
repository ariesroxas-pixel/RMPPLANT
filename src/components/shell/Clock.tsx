"use client";

import { useEffect, useState } from "react";
import { TIME_ZONE } from "@/lib/format";

const DATE = new Intl.DateTimeFormat("en-PH", {
  timeZone: TIME_ZONE,
  weekday: "long",
  year: "numeric",
  month: "long",
  day: "numeric",
});
const TIME = new Intl.DateTimeFormat("en-PH", {
  timeZone: TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});

/** Today's date and the time in the Philippines, ticking every second. */
export function Clock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, []);
  if (!now) return <div className="h-9" />;
  return (
    <div className="text-right leading-tight" aria-label="Date and time">
      <div className="text-sm font-semibold text-slate-800 tabular-nums">{TIME.format(now)}</div>
      <div className="text-xs text-slate-500">{DATE.format(now)}</div>
    </div>
  );
}
