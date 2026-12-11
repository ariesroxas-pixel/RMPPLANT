"use client";

import Link from "next/link";
import { useCurrentUser } from "@/components/AuthProvider";
import { Badge, Button, Card, Spinner } from "@/components/ui";
import { deleteAnnouncement, useAnnouncements, type Announcement } from "@/lib/announcements/data";
import { formatDateTime, friendlyError } from "@/lib/format";

export function AnnouncementList({
  announcements,
  limit,
  onEdit,
  onMessage,
}: {
  announcements: Announcement[] | null;
  limit?: number;
  onEdit?: (a: Announcement) => void;
  onMessage?: (tone: "success" | "error", text: string) => void;
}) {
  const { can } = useCurrentUser();
  if (!announcements) return <Spinner />;
  const shown = limit ? announcements.slice(0, limit) : announcements;
  if (shown.length === 0) return <p className="text-sm text-slate-500">No announcements.</p>;
  return (
    <ul className="space-y-3">
      {shown.map((a) => (
        <li key={a.id} className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="font-medium">
                {a.pinned && <Badge tone="sky">Pinned</Badge>} {a.title}
              </h3>
              <p className="text-xs text-slate-500">
                {a.createdByName} · {formatDateTime(a.createdAt)}
              </p>
            </div>
            {onEdit && can("postAnnouncements") && (
              <span className="flex gap-1">
                <Button variant="ghost" onClick={() => onEdit(a)}>
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  className="text-red-700"
                  onClick={async () => {
                    if (!window.confirm(`Remove "${a.title}"?`)) return;
                    try {
                      await deleteAnnouncement(a.id);
                      onMessage?.("success", "Announcement removed.");
                    } catch (err) {
                      onMessage?.("error", friendlyError(err));
                    }
                  }}
                >
                  Remove
                </Button>
              </span>
            )}
          </div>
          {a.body && <p className="mt-2 text-sm whitespace-pre-line">{a.body}</p>}
        </li>
      ))}
    </ul>
  );
}

/** Latest announcements on the dashboard. */
export function AnnouncementsCard() {
  const { announcements } = useAnnouncements();
  if (announcements && announcements.length === 0) return null;
  return (
    <Card title="Announcements">
      <AnnouncementList announcements={announcements} limit={3} />
      <Link href="/announcements/" className="mt-3 inline-block text-sm text-brand-700 underline">
        All announcements
      </Link>
    </Card>
  );
}
