"use client";

import { useOnline } from "@/lib/useOnline";

/** Shows whether the browser currently has a network connection. */
export function ConnectionStatus() {
  const online = useOnline();

  return (
    <span
      role="status"
      className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-medium ${
        online ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-900"
      }`}
    >
      <span aria-hidden className={`h-2 w-2 rounded-full ${online ? "bg-emerald-600" : "bg-amber-600"}`} />
      {online ? "Online" : "Offline — entries will sync when the connection returns"}
    </span>
  );
}
