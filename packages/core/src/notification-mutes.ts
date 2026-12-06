// Dec 3 batch 47 (note 12): turning off notifications about a task or a project, from an Inbox card, an email
// footer, or Settings → Notifications. The database check is notification_muted()
// (20261203040000_dec3_b47_notifications_a.sql); this file holds the pure rules both sides of the app share.
// Browser + server.

import type { Json } from "./supabase/database.types";

export type MuteScope = "task" | "project";
export type MuteSource = "inbox" | "email" | "slack" | "settings";
export const MUTE_SCOPES = ["task", "project"] as const satisfies readonly MuteScope[];
export const MUTE_SOURCES = ["inbox", "email", "slack", "settings"] as const satisfies readonly MuteSource[];

// How long an email's mute link works (create_notification_mute_link).
export const MUTE_LINK_DAYS = 7;
export const MUTE_LINK_PATTERN = /^alhc_mute_[0-9a-f]{64}$/;

export const isMuteScope = (value: unknown): value is MuteScope => value === "task" || value === "project";
export const isMuteSource = (value: unknown): value is MuteSource =>
  typeof value === "string" && (MUTE_SOURCES as readonly string[]).includes(value);

// One mute as Settings → Notifications lists it. The name is null when the person can't open it any more.
export type NotificationMute = {
  id: string;
  scope: MuteScope;
  targetId: string | null;
  name: string | null;
  createdAt: string;
};

export type MuteTarget = { id: string; name: string };
export type MuteTargets = { task: MuteTarget | null; project: MuteTarget | null };

// What an Inbox card can turn off: its task (task items) and its project (the task's first readable project, a
// project message's or status update's project, or an item about a project). Team messages and private tasks
// have no project.
export function inboxMuteTargets(item: {
  taskId: string | null;
  taskTitle: string;
  message: { projectId: string; projectName: string } | null;
  statusUpdate: { projectId: string; projectName: string } | null;
  project: { id: string; name: string } | null;
  taskProject?: { id: string; name: string } | null;
}): MuteTargets {
  const task = item.taskId ? { id: item.taskId, name: item.taskTitle } : null;
  const project = item.message
    ? { id: item.message.projectId, name: item.message.projectName }
    : item.statusUpdate
      ? { id: item.statusUpdate.projectId, name: item.statusUpdate.projectName }
      : item.project
        ? { id: item.project.id, name: item.project.name }
        : item.taskProject
          ? { id: item.taskProject.id, name: item.taskProject.name }
          : null;
  return { task, project };
}

// The toast after turning something off.
export function muteToastText(scope: MuteScope, name: string | null): string {
  const quoted = name ? `“${name}”` : null;
  if (scope === "project") return quoted ? `Turned off for project ${quoted}` : "Turned off for this project";
  return quoted ? `Turned off for ${quoted}` : "Turned off for this task";
}

// How Settings names a mute.
export function muteLabel(mute: Pick<NotificationMute, "scope" | "name">): string {
  if (!mute.name) return mute.scope === "project" ? "A project you can no longer open" : "A task you can no longer open";
  return mute.scope === "project" ? `Project “${mute.name}”` : `Task “${mute.name}”`;
}

function objectOf(value: Json | undefined): Record<string, Json | undefined> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, Json | undefined>) : null;
}

const uuidOrNull = (value: Json | undefined): string | null =>
  typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value) ? value : null;

// What an outbox email can offer to mute: a comment email (the task, and the project it links to) or a
// notification email (its task and project). Other emails have no mute links.
export function emailMuteTargets(row: {
  task_id: string | null;
  comment_id: string | null;
  payload: Json;
}): { taskId: string | null; projectId: string | null; category: string } | null {
  const payload = objectOf(row.payload);
  if (!payload) return null;
  if (row.comment_id && payload.kind === "comment") {
    const taskId = row.task_id;
    if (!taskId) return null;
    return { taskId, projectId: uuidOrNull(payload.project_id), category: payload.mentioned === true ? "mention" : "comment" };
  }
  if (payload.kind === "notification") {
    const taskId = uuidOrNull(payload.task_id);
    const projectId = uuidOrNull(payload.project_id);
    if (!taskId && !projectId) return null;
    return { taskId, projectId, category: typeof payload.category === "string" ? payload.category : "rule" };
  }
  return null;
}

// The footer links' addresses: the signed-in confirm page with the scope preselected.
export function muteLinkUrls(
  origin: string,
  token: string,
  targets: { taskId: string | null; projectId: string | null },
): { task: string | null; project: string | null } {
  const base = `${origin.replace(/\/+$/, "")}/notifications/mute?t=${encodeURIComponent(token)}`;
  return {
    task: targets.taskId ? `${base}&s=task` : null,
    project: targets.projectId ? `${base}&s=project` : null,
  };
}

// What notification_mute_link_info returns.
export type MuteLinkInfo =
  | { status: "unknown" | "expired" | "other_person" }
  | {
      status: "ok";
      task: MuteTarget | null;
      project: MuteTarget | null;
      category: string | null;
      muted: { task: boolean; project: boolean };
    };

export function parseMuteLinkInfo(value: Json | null | undefined): MuteLinkInfo {
  const row = objectOf(value ?? undefined);
  const status = row?.status;
  if (status === "expired" || status === "other_person") return { status };
  if (status !== "ok" || !row) return { status: "unknown" };
  const task = objectOf(row.task);
  const project = objectOf(row.project);
  const muted = objectOf(row.muted);
  return {
    status: "ok",
    task: task && typeof task.id === "string" ? { id: task.id, name: typeof task.title === "string" ? task.title : "" } : null,
    project:
      project && typeof project.id === "string"
        ? { id: project.id, name: typeof project.name === "string" ? project.name : "" }
        : null,
    category: typeof row.category === "string" ? row.category : null,
    muted: { task: muted?.task === true, project: muted?.project === true },
  };
}
