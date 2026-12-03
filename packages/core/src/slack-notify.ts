// Dec 3 batch 47 (S10, Avi's notes 15 and 16): Slack DMs and what comes back from Slack — pure rules shared
// by the DM drain (apps/web/src/lib/slack-dm.ts) and the inbound routes (/api/slack/events,
// /api/slack/interactivity). No network, no tokens, nothing framework-specific.
import { isApiError } from "./api/core/errors";
import { SLACK_SHORTCUT_CALLBACK } from "./slack";

// --------------------------------------------------------------------------------------------------------
// DMs
// --------------------------------------------------------------------------------------------------------

// What claim_slack_dms hands the drain (the payload is inbox_item_email_parts + category / item kind).
export type SlackDmRow = {
  id: string;
  profileId: string;
  slackUserId: string | null;
  category: string;
  taskId: string | null;
  projectId: string | null;
  payload: Record<string, unknown>;
  attempts: number;
};

const str = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

export function parseSlackDmRow(value: unknown): SlackDmRow | null {
  if (!value || typeof value !== "object") return null;
  const o = value as Record<string, unknown>;
  const id = str(o.id);
  const profileId = str(o.profile_id);
  if (!id || !profileId) return null;
  return {
    id,
    profileId,
    slackUserId: str(o.slack_user_id),
    category: str(o.category) ?? "rule",
    taskId: str(o.task_id),
    projectId: str(o.project_id),
    payload: o.payload && typeof o.payload === "object" ? (o.payload as Record<string, unknown>) : {},
    attempts: typeof o.attempts === "number" ? o.attempts : 1,
  };
}

// Slack mrkdwn: &, <, > are the only characters to escape; values never become links or mentions.
export function slackEscapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// "Dana assigned you", "Dana mentioned you on", … (the Inbox's wording, shortened for a DM).
export function slackDmVerb(payload: Record<string, unknown>): string {
  const kind = str(payload.item_kind) ?? "";
  const event = str(payload.event);
  if (payload.reminder === true || kind === "reminder") return "Reminder:";
  switch (kind) {
    case "assigned":
      return "assigned you";
    case "mention":
      return "mentioned you on";
    case "comment":
      return "commented on";
    case "completed":
      return "completed";
    case "approval_requested":
      return event === "approver_added" ? "made you an approver of" : "asked you to approve";
    case "approval_decided":
      return "decided on";
    case "message":
      return "posted in";
    case "status_update":
      return "posted a status update on";
    default:
      return "updated";
  }
}

export type SlackDmLinks = { open: string | null; muteTask: string | null; muteProject: string | null; settings: string };

export function slackDmLinks(
  origin: string,
  payload: Record<string, unknown>,
  mute: { task: string | null; project: string | null } | null,
): SlackDmLinks {
  const base = origin.replace(/\/+$/, "");
  const path = str(payload.path);
  return {
    open: path && path.startsWith("/") && !path.startsWith("//") ? `${base}${path}` : null,
    muteTask: mute?.task ?? null,
    muteProject: mute?.project ?? null,
    settings: `${base}/?settings=notifications`,
  };
}

// The DM: one line of text (Slack's notification preview), the detail as a quote, plain URL buttons.
export function slackDmMessage(payload: Record<string, unknown>, links: SlackDmLinks) {
  const actor = str(payload.actor_name) ?? "Someone";
  const title = str(payload.title) ?? "a task";
  const verb = slackDmVerb(payload);
  const where = str(payload.group_label);
  const detail = str(payload.detail);
  const line = verb === "Reminder:" ? `Reminder: “${title}”` : `${actor} ${verb} “${title}”`;
  const text = where ? `${line} · ${where}` : line;
  const titleText = links.open ? `<${links.open}|${slackEscapeText(title)}>` : `*${slackEscapeText(title)}*`;
  const lead =
    verb === "Reminder:" ? `Reminder: ${titleText}` : `*${slackEscapeText(actor)}* ${slackEscapeText(verb)} ${titleText}`;
  const blocks: Record<string, unknown>[] = [
    { type: "section", text: { type: "mrkdwn", text: lead.slice(0, 2900) } },
  ];
  if (detail) {
    blocks.push({ type: "section", text: { type: "mrkdwn", text: `>${slackEscapeText(detail).slice(0, 2800)}` } });
  }
  if (where) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: slackEscapeText(where).slice(0, 2000) }] });
  const button = (label: string, url: string, primary = false) => ({
    type: "button",
    text: { type: "plain_text", text: label },
    url,
    ...(primary ? { style: "primary" } : {}),
  });
  const buttons = [
    links.open ? button("Open task", links.open, true) : null,
    links.muteTask ? button("Mute this task", links.muteTask) : null,
    links.muteProject ? button("Mute this project", links.muteProject) : null,
    button("Notification settings", links.settings),
  ].filter(Boolean);
  blocks.push({ type: "actions", elements: buttons });
  return { text: text.slice(0, 3000), blocks };
}

// What a Slack error means for the DM (complete_slack_dm's outcome).
export type SlackDmFailure = "gone" | "scope" | "auth" | "retry" | "error";

export function slackDmFailure(code: string): SlackDmFailure {
  if (["user_not_found", "user_disabled", "cannot_dm_bot", "channel_not_found", "is_archived"].includes(code)) return "gone";
  if (code === "missing_scope") return "scope";
  if (["invalid_auth", "token_revoked", "account_inactive", "not_authed", "token_expired", "team_disabled"].includes(code)) return "auth";
  if (code === "ratelimited" || code === "network" || code === "timeout" || /^http_5\d\d$/.test(code) || code === "http_429") {
    return "retry";
  }
  return "error";
}

// When a drain run can't post at all, what every row it still holds gets: the same outcome for all of them,
// never a made-up final "not connected". No bot token because Slack isn't connected (not_found) is final;
// a failed read of the token (the database or the network) is a retry. After Slack refused the token or a
// scope, the rest get that same answer (auth / scope), as if each had been tried.
export type SlackDmStop = { outcome: SlackDmFailure; errorCode: string; neededScopes?: string[] | null };

export function slackDmTokenReadStop(error: unknown): SlackDmStop {
  return isApiError(error) && error.code === "not_found"
    ? { outcome: "error", errorCode: "not_connected" }
    : { outcome: "retry", errorCode: "token_unavailable" };
}

// --------------------------------------------------------------------------------------------------------
// Inbound: Events API
// --------------------------------------------------------------------------------------------------------

export const SLACK_INBOUND_MAX_BYTES = 256 * 1024;

const TS = /^\d{1,20}\.\d{1,20}$/;

export type SlackEventAction =
  | { kind: "challenge"; challenge: string }
  | { kind: "reply"; eventId: string; team: string; channel: string; thread: string; ts: string; user: string; text: string }
  | { kind: "ignore"; reason: string };

// A message event is a reply only when it's a plain message typed by a person inside a thread (not the thread's
// first message, not an edit, removal, or bot message). Anything else is acknowledged and ignored.
export function slackEventAction(body: unknown): SlackEventAction {
  if (!body || typeof body !== "object") return { kind: "ignore", reason: "not_json" };
  const o = body as Record<string, unknown>;
  if (o.type === "url_verification") {
    const challenge = str(o.challenge);
    return challenge && challenge.length <= 200 ? { kind: "challenge", challenge } : { kind: "ignore", reason: "bad_challenge" };
  }
  if (o.type !== "event_callback") return { kind: "ignore", reason: "type" };
  const event = o.event && typeof o.event === "object" ? (o.event as Record<string, unknown>) : null;
  const eventId = str(o.event_id);
  const team = str(o.team_id);
  if (!event || !eventId || !team) return { kind: "ignore", reason: "shape" };
  if (event.type !== "message") return { kind: "ignore", reason: "event_type" };
  // A reply also sent to the channel ("Also send to #channel") is still a reply: subtype thread_broadcast,
  // with the same user, ts, thread_ts, and text. Edits, removals, bot messages, and the rest stay ignored.
  if (event.subtype !== undefined && event.subtype !== null && event.subtype !== "thread_broadcast") {
    return { kind: "ignore", reason: "subtype" };
  }
  if (event.bot_id || event.bot_profile) return { kind: "ignore", reason: "bot" };
  const channel = str(event.channel);
  const thread = str(event.thread_ts);
  const ts = str(event.ts);
  const user = str(event.user);
  const text = typeof event.text === "string" ? event.text : "";
  if (!channel || !user || !ts || !TS.test(ts)) return { kind: "ignore", reason: "shape" };
  if (!thread || !TS.test(thread) || thread === ts) return { kind: "ignore", reason: "not_reply" };
  if (!text.trim()) return { kind: "ignore", reason: "empty" };
  return { kind: "reply", eventId, team, channel, thread, ts, user, text: text.slice(0, 20000) };
}

// --------------------------------------------------------------------------------------------------------
// Inbound: Interactivity (the "Create task in ALHC" message shortcut)
// --------------------------------------------------------------------------------------------------------

// The manifest's message shortcut (core slack.ts).
export const SLACK_CREATE_TASK_CALLBACK = SLACK_SHORTCUT_CALLBACK;

export type SlackShortcutAction =
  | {
      kind: "create_task";
      team: string;
      user: string;
      channel: string;
      messageTs: string;
      text: string;
      responseUrl: string | null;
    }
  | { kind: "ignore"; reason: string };

export function slackShortcutAction(payload: unknown): SlackShortcutAction {
  if (!payload || typeof payload !== "object") return { kind: "ignore", reason: "not_json" };
  const o = payload as Record<string, unknown>;
  if (o.type !== "message_action") return { kind: "ignore", reason: "type" };
  if (o.callback_id !== SLACK_CREATE_TASK_CALLBACK) return { kind: "ignore", reason: "callback" };
  const team = str((o.team as Record<string, unknown> | undefined)?.id);
  const user = str((o.user as Record<string, unknown> | undefined)?.id);
  const channel = str((o.channel as Record<string, unknown> | undefined)?.id);
  const message = o.message && typeof o.message === "object" ? (o.message as Record<string, unknown>) : null;
  const messageTs = str(message?.ts) ?? str(o.message_ts);
  if (!team || !user || !channel || !messageTs || !TS.test(messageTs)) return { kind: "ignore", reason: "shape" };
  const responseUrl = str(o.response_url);
  return {
    kind: "create_task",
    team,
    user,
    channel,
    messageTs,
    text: typeof message?.text === "string" ? message.text.slice(0, 20000) : "",
    // Only Slack's own hooks host: the route never posts anywhere else.
    responseUrl: responseUrl && /^https:\/\/hooks\.slack\.com\//.test(responseUrl) ? responseUrl : null,
  };
}

// Slack's link markup to text: <#C…|general> → #general, <!here> → @here, <url|label> → label, <url> → url.
// User mentions (<@U…>) are left as they are; entities stay encoded.
function slackLinksToText(text: string): string {
  return text
    .replace(/<#[CG][A-Z0-9]+(?:\|([^>]*))?>/g, (_, name?: string) => (name ? `#${name}` : "#channel"))
    .replace(/<!(here|channel|everyone)[^>]*>/g, "@$1")
    .replace(/<((?:https?|mailto):[^|>]+)\|([^>]+)>/g, "$2")
    .replace(/<((?:https?|mailto):[^>]+)>/g, "$1");
}

// Slack's markup to plain text: <@U…> → @someone, <url|label> → label, <url> → url, entities decoded.
export function slackPlainText(text: string): string {
  return slackLinksToText(
    text.replace(/<@[UW][A-Z0-9]+(?:\|([^>]*))?>/g, (_, name?: string) => (name ? `@${name}` : "@someone")),
  )
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

// A reply typed in a task's Slack thread, before record_slack_thread_reply: the same link conversion as the
// shortcut, but <@U…> stays for the database to turn into the linked person's @handle, and entities stay
// encoded because the database decodes them once after matching mentions.
export function slackReplyText(text: string): string {
  return slackLinksToText(text);
}

// The task's name: the message's first non-empty line (≤ 200), else "Task from Slack".
export function slackTaskTitle(text: string): string {
  const line = slackPlainText(text)
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .find(Boolean);
  if (!line) return "Task from Slack";
  return line.length > 200 ? `${line.slice(0, 199).trimEnd()}…` : line;
}

export function slackTaskNotes(text: string, permalink: string | null): string {
  const body = slackPlainText(text).trim();
  return [body, permalink ? `From Slack: ${permalink}` : "From Slack"].filter(Boolean).join("\n\n").slice(0, 20000);
}

// What the person sees in Slack after the shortcut or a reply that wasn't added (only they see it).
export function slackInboundReply(status: string, taskUrl: string | null, settingsUrl: string): string {
  switch (status) {
    case "created":
      return taskUrl ? `Task created in ALHC Projects: ${taskUrl}` : "Task created in ALHC Projects.";
    case "duplicate":
      return taskUrl ? `You already made a task from this message: ${taskUrl}` : "You already made a task from this message.";
    case "not_linked":
      return `Link your Slack account in ALHC Projects first (Settings → Notifications): ${settingsUrl}`;
    case "no_channel":
      return "This channel isn't connected to an ALHC project. A project's Owner connects it in the project's Settings → Integrations.";
    case "no_access":
      return "Your role in this project doesn't let you do that in ALHC Projects.";
    case "not_connected":
      return "This Slack workspace isn't connected to ALHC Projects.";
    case "reply_not_linked":
      return `Your reply wasn't added to the task: link your Slack account in ALHC Projects (Settings → Notifications) first: ${settingsUrl}`;
    case "reply_no_access":
      return "Your reply wasn't added to the task: you can't comment on it in ALHC Projects.";
    default:
      return "Something went wrong. Try again in ALHC Projects.";
  }
}
