"use client";

import { useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { AnnouncementList } from "@/components/Announcements";
import { Alert, Button, Card, PageHeader, TextField } from "@/components/ui";
import { saveAnnouncement, useAnnouncements, type Announcement } from "@/lib/announcements/data";
import { friendlyError } from "@/lib/format";
import { useOnline } from "@/lib/useOnline";

export default function AnnouncementsPage() {
  const { can } = useCurrentUser();
  const online = useOnline();
  const { announcements, error } = useAnnouncements();
  const canPost = can("postAnnouncements");
  const [editing, setEditing] = useState<Announcement | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  return (
    <>
      <PageHeader title="Announcements" description="Notices from the Inventory Management Head for everyone." />
      <div className="space-y-6">
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {error && <Alert tone="error">{error}</Alert>}
        {canPost && (
          <Card title={editing ? "Edit announcement" : "Post an announcement"}>
            <AnnouncementForm
              key={`${formKey}-${editing?.id ?? "new"}`}
              initial={editing}
              disabled={!online}
              onCancel={editing ? () => setEditing(null) : undefined}
              onSubmit={async (a) => {
                try {
                  await saveAnnouncement({ ...a, id: editing?.id });
                  setMessage({ tone: "success", text: editing ? "Announcement updated." : "Announcement posted." });
                  setEditing(null);
                  setFormKey((k) => k + 1);
                } catch (err) {
                  setMessage({ tone: "error", text: friendlyError(err) });
                }
              }}
            />
          </Card>
        )}
        <AnnouncementList
          announcements={announcements}
          onEdit={canPost ? setEditing : undefined}
          onMessage={(tone, text) => setMessage({ tone, text })}
        />
      </div>
    </>
  );
}

function AnnouncementForm({
  initial,
  disabled,
  onSubmit,
  onCancel,
}: {
  initial: Announcement | null;
  disabled: boolean;
  onSubmit: (a: { title: string; body: string; pinned: boolean }) => Promise<void>;
  onCancel?: () => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [pinned, setPinned] = useState(initial?.pinned ?? false);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit({ title: title.trim(), body: body.trim(), pinned });
      }}
    >
      <TextField label="Title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required />
      <div>
        <label htmlFor="announcement-body" className="mb-1 block text-sm font-medium text-slate-700">
          Announcement
        </label>
        <textarea
          id="announcement-body"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          maxLength={2000}
          rows={4}
          className="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-brand-600 focus:ring-1 focus:ring-brand-600 focus:outline-none"
        />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
        Pin to the top
      </label>
      <div className="flex gap-2">
        <Button type="submit" disabled={disabled}>
          {initial ? "Save" : "Post"}
        </Button>
        {onCancel && (
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
