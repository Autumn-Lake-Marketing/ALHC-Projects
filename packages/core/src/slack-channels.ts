import type { Json } from "./supabase/database.types";

// Dec 3 batch 47 (Avi's note 16, outbound): a project's own Slack channel. The project's Owners make a
// channel for it (or connect one the workspace's Slack app already sees) in Settings → Integrations, and
// the project's activity posts there: one thread per task (the first post is a card linking back to the
// task, later ones are replies). Mirrors project_slack_channel() / set_project_slack_channel() in
// supabase/migrations/20261203090000_dec3_b47_slack_channels_a.sql.

// The kinds of activity a project channel can post, in the order the settings list them. Keep in step with
// the events CHECKs and queue_project_slack_activity() in the migration (a unit test reads it).
export const SLACK_ACTIVITY_EVENTS = [
  "task_created",
  "assigned",
  "completed",
  "comment",
  "approval_sent",
  "approval_decided",
  "due_changed",
] as const;

export type SlackActivityEvent = (typeof SLACK_ACTIVITY_EVENTS)[number];

export const SLACK_ACTIVITY_LABELS: Record<SlackActivityEvent, string> = {
  task_created: "A task is created",
  assigned: "A task is assigned",
  completed: "A task is completed",
  comment: "Someone comments",
  approval_sent: "A task is sent for approval",
  approval_decided: "An approval is decided",
  due_changed: "A due date changes",
};

export const isSlackActivityEvent = (value: unknown): value is SlackActivityEvent =>
  typeof value === "string" && (SLACK_ACTIVITY_EVENTS as readonly string[]).includes(value);

// Each kind once, in the usual order; unknown values dropped.
export function cleanSlackEvents(values: readonly unknown[]): SlackActivityEvent[] {
  return SLACK_ACTIVITY_EVENTS.filter((e) => values.includes(e));
}

export type ProjectSlackChannel = {
  channel: { id: string; name: string; isPrivate: boolean; destinationId: string };
  events: SlackActivityEvent[];
  threaded: boolean;
  // The workspace's Slack app is still connected (posts wait for a reconnect otherwise).
  connected: boolean;
  createdAt: string | null;
};

export function parseProjectSlackChannel(value: Json | null | undefined): ProjectSlackChannel | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  const c = r.channel && typeof r.channel === "object" && !Array.isArray(r.channel) ? (r.channel as Record<string, unknown>) : null;
  if (!c || typeof c.id !== "string" || typeof c.name !== "string" || typeof c.destination_id !== "string") return null;
  return {
    channel: { id: c.id, name: c.name, isPrivate: c.is_private === true, destinationId: c.destination_id },
    events: cleanSlackEvents(Array.isArray(r.events) ? r.events : []),
    threaded: r.threaded !== false,
    connected: r.connected !== false,
    createdAt: typeof r.created_at === "string" ? r.created_at : null,
  };
}

// Slack channel names: lowercase letters, numbers, hyphens, and underscores, 1–80 characters.
export const SLACK_CHANNEL_NAME_PATTERN = /^[a-z0-9_-]{1,80}$/;

export function slackChannelNameProblem(name: string): string | null {
  const n = name.trim().replace(/^#/, "");
  if (!n) return "Name the channel.";
  if (n.length > 80) return "Slack channel names are at most 80 characters.";
  if (!SLACK_CHANNEL_NAME_PATTERN.test(n)) return "Use lowercase letters, numbers, hyphens, and underscores only.";
  return null;
}

// A channel name from a project's name: "Spring Launch (2027)" → "spring-launch-2027". Empty when nothing
// usable is left.
export function slackChannelNameFrom(projectName: string): string {
  return projectName
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 80)
    .replace(/[-_]+$/g, "");
}

// What chat.postMessage answered for a channel post: its channel and ts (the first post of a task becomes
// the task's thread). Null when the body isn't a successful Web API answer.
export function slackPostedMessage(body: string): { channel: string; ts: string } | null {
  try {
    const parsed = JSON.parse(body) as { ok?: unknown; channel?: unknown; ts?: unknown };
    if (parsed.ok !== true) return null;
    if (typeof parsed.channel !== "string" || !/^[A-Z0-9]{6,30}$/.test(parsed.channel)) return null;
    if (typeof parsed.ts !== "string" || !/^\d{1,20}\.\d{1,20}$/.test(parsed.ts)) return null;
    return { channel: parsed.channel, ts: parsed.ts };
  } catch {
    return null;
  }
}

// Who a public channel shows the project's activity to. Null for a private channel (only the people in it,
// whom someone invited on purpose).
export function slackChannelExposure(
  project: { visibility: string | null },
  channel: { name: string; isPrivate: boolean },
): string | null {
  if (channel.isPrivate) return null;
  const name = `#${channel.name.replace(/^#/, "")}`;
  return project.visibility === "team"
    ? `${name} is public: everyone in it sees task names and comments, even people who aren’t in this project.`
    : `This project is private, but ${name} is public: everyone in it sees task names and comments.`;
}
