// Dec 3 batch 47 (S4): the notifications area's types and pure mappers (no database access; safe to import
// anywhere, the browser included). Mutes themselves are described in ../../notification-mutes.ts.
import type { MuteScope, MuteSource, NotificationMute } from "../../notification-mutes";
import type { NotificationKind } from "../../notifications";
import type { Json } from "../../supabase/database.types";

export type { NotificationMute };

export type MuteInput = { scope: MuteScope; taskId?: string | null; projectId?: string | null; source?: MuteSource };

// What mute_notifications / use_notification_mute_link answered.
// `created` is false when it was already muted (then Undo would turn back on something muted earlier).
export type MuteResult = { muteId: string; scope: MuteScope; name: string | null; created: boolean };

// The switches a "Turn off this type" changed, so Undo can put them back.
export type KindSwitches = { kind: NotificationKind; inbox: boolean; email: boolean; slack: boolean };

export function muteResultFrom(value: Json | null | undefined): MuteResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, Json | undefined>;
  const scope = row.scope;
  if (typeof row.mute_id !== "string" || (scope !== "task" && scope !== "project")) return null;
  return { muteId: row.mute_id, scope, name: typeof row.label === "string" ? row.label : null, created: row.created !== false };
}

export type MuteRow = {
  id: string;
  scope: string;
  task_id: string | null;
  project_id: string | null;
  created_at: string;
};

// Mutes newest first, with the names the person can still read (a missing name = they can't open it).
export function mutesFromRows(
  rows: readonly MuteRow[],
  taskNames: ReadonlyMap<string, string>,
  projectNames: ReadonlyMap<string, string>,
): NotificationMute[] {
  return rows
    .filter((r) => r.scope === "task" || r.scope === "project")
    .map((r) => {
      const scope = r.scope as MuteScope;
      const targetId = scope === "task" ? r.task_id : r.project_id;
      const name = targetId ? ((scope === "task" ? taskNames : projectNames).get(targetId) ?? null) : null;
      return { id: r.id, scope, targetId, name, createdAt: r.created_at };
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}
