// Dec 3 batch 47 (S4): the notifications area's reads. Every function takes the caller's ApiContext first and
// reads only through ctx.db (RLS decides: a person reads only their own mutes, and names only of tasks and
// projects they can still open); no Next.js here.
import { type ApiContext, read } from "../core/context";
import { mutesFromRows, type NotificationMute } from "./model";
import { MUTE_LINK_PATTERN, type MuteLinkInfo, parseMuteLinkInfo } from "../../notification-mutes";

// Settings → Notifications → Turned off for. Null on a database without this release's update.
export const listMyNotificationMutes = read(async (ctx: ApiContext): Promise<NotificationMute[] | null> => {
  const supabase = ctx.db;
  const result = await supabase
    .from("notification_mutes")
    .select("id, scope, task_id, project_id, created_at")
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(500);
  if (result.error) {
    if (result.error.code === "PGRST205" || result.error.code === "42P01") return null;
    throw new Error(`Failed to load your muted tasks and projects: ${result.error.message}`);
  }
  const rows = result.data ?? [];
  const taskIds = [...new Set(rows.flatMap((r) => (r.scope === "task" && r.task_id ? [r.task_id] : [])))];
  const projectIds = [...new Set(rows.flatMap((r) => (r.scope === "project" && r.project_id ? [r.project_id] : [])))];
  const [tasks, projects] = await Promise.all([
    taskIds.length
      ? supabase.from("tasks").select("id, title").in("id", taskIds).is("deleted_at", null)
      : Promise.resolve({ data: [] as { id: string; title: string }[] }),
    projectIds.length
      ? supabase.from("projects").select("id, name").in("id", projectIds).is("deleted_at", null)
      : Promise.resolve({ data: [] as { id: string; name: string }[] }),
  ]);
  return mutesFromRows(
    rows,
    new Map((tasks.data ?? []).map((t) => [t.id, t.title] as const)),
    new Map((projects.data ?? []).map((p) => [p.id, p.name] as const)),
  );
});

// The email link's confirm page (notification_mute_link_info: opening it changes nothing).
export async function getNotificationMuteLink(ctx: ApiContext, token: string): Promise<MuteLinkInfo> {
  if (typeof token !== "string" || !MUTE_LINK_PATTERN.test(token)) return { status: "unknown" };
  const result = await ctx.db.rpc("notification_mute_link_info", { link_token: token });
  if (result.error) return { status: "unknown" };
  return parseMuteLinkInfo(result.data);
}
