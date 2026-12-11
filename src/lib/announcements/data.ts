"use client";

import { camelRow } from "../data/convert";
import { notifyChanged, useLive } from "../data/live";
import { getSupabase, rpc } from "../supabase";

export interface Announcement {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  createdAt: string;
  createdByName: string;
}

async function load(): Promise<Announcement[]> {
  const { data, error } = await getSupabase()
    .from("announcements")
    .select("*")
    .order("pinned", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw error;
  return (data ?? []).map((row) => camelRow<Announcement>(row));
}

/** Announcements from the Head, pinned first, then newest first. */
export function useAnnouncements() {
  const live = useLive("announcements", ["announcements"], load);
  return { announcements: live.data, error: live.error };
}

export async function saveAnnouncement(a: { id?: string; title: string; body: string; pinned: boolean }) {
  await rpc("save_announcement", { p: a });
  await notifyChanged("announcements");
}

export async function deleteAnnouncement(id: string) {
  await rpc("delete_announcement", { p_id: id });
  await notifyChanged("announcements");
}
