import "server-only";

// Nov 2 notes (batch 14, 105): the Slack Web API calls the app makes with the workspace's bot token.
// Dec 3 batch 47: one caller for every method (slackCall: GET with a query, or POST with JSON), auth.test
// also answers the token's scopes (Slack's x-oauth-scopes header), and a missing_scope error keeps what
// Slack said is needed. Fixed host, no redirects, 10 s. Errors carry Slack's error code only — never the
// token, and nothing about who was looked up.
import { parseNeededScopes, parseSlackScopes } from "@alhc/core/slack";

export type SlackChannel = { id: string; name: string; is_private: boolean };

type SlackRequest = { http?: "GET" | "POST"; params?: Record<string, string>; json?: Record<string, unknown> };

export class SlackApiError extends Error {
  constructor(
    readonly code: string,
    // missing_scope: the scopes Slack said the call needs.
    readonly needed: string[] = [],
  ) {
    super(code);
  }
}

export async function slackCall(method: string, token: string, request: SlackRequest = {}) {
  if (!/^[a-z]+(\.[a-zA-Z]+)+$/.test(method)) throw new SlackApiError("invalid_method");
  const http = request.http ?? (request.json ? "POST" : "GET");
  const query = request.params ? `?${new URLSearchParams(request.params).toString()}` : "";
  const response = await fetch(`https://slack.com/api/${method}${query}`, {
    method: http,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(request.json ? { "Content-Type": "application/json; charset=utf-8" } : {}),
    },
    body: request.json ? JSON.stringify(request.json) : undefined,
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !body) throw new SlackApiError(`http_${response.status}`);
  if (body.ok !== true) {
    const code = typeof body.error === "string" ? body.error : "unknown_error";
    throw new SlackApiError(code, code === "missing_scope" ? parseNeededScopes(body.needed) : []);
  }
  return { body, headers: response.headers };
}

export async function slackAuthTest(token: string) {
  const { body, headers } = await slackCall("auth.test", token);
  return {
    teamId: typeof body.team_id === "string" ? body.team_id : null,
    teamName: typeof body.team === "string" ? body.team : null,
    botUserId: typeof body.user_id === "string" ? body.user_id : null,
    // The token's scopes as Slack reports them (null when the header isn't there).
    scopes: parseSlackScopes(headers.get("x-oauth-scopes")),
  };
}

// Public channels and the private ones the app was invited to (archived ones left out), ≤ 5,000.
export async function slackListChannels(token: string): Promise<SlackChannel[]> {
  const out: SlackChannel[] = [];
  let cursor = "";
  for (let page = 0; page < 5; page++) {
    const { body } = await slackCall("conversations.list", token, {
      params: {
        types: "public_channel,private_channel",
        exclude_archived: "true",
        limit: "1000",
        ...(cursor ? { cursor } : {}),
      },
    });
    for (const c of Array.isArray(body.channels) ? body.channels : []) {
      const o = c as Record<string, unknown>;
      if (typeof o.id === "string" && typeof o.name === "string") {
        out.push({ id: o.id, name: o.name, is_private: o.is_private === true });
      }
    }
    const next = (body.response_metadata as { next_cursor?: unknown } | undefined)?.next_cursor;
    cursor = typeof next === "string" ? next : "";
    if (!cursor) break;
  }
  return out;
}

// A member of the Slack workspace (users.lookupByEmail / users.info).
export type SlackMember = {
  id: string;
  teamId: string | null;
  // The name people see in Slack (display name, else real name, else the handle).
  name: string | null;
  deleted: boolean;
  isBot: boolean;
};

function toMember(user: unknown): SlackMember | null {
  if (!user || typeof user !== "object") return null;
  const u = user as Record<string, unknown>;
  if (typeof u.id !== "string") return null;
  const profile = (u.profile && typeof u.profile === "object" ? u.profile : {}) as Record<string, unknown>;
  const pick = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    id: u.id,
    teamId: pick(u.team_id),
    name: pick(profile.display_name) ?? pick(profile.real_name) ?? pick(u.real_name) ?? pick(u.name),
    deleted: u.deleted === true,
    isBot: u.is_bot === true || u.id === "USLACKBOT",
  };
}

// Who uses an email address in Slack (users:read.email). null = nobody (Slack's users_not_found).
export async function slackLookupByEmail(token: string, email: string): Promise<SlackMember | null> {
  try {
    const { body } = await slackCall("users.lookupByEmail", token, { params: { email } });
    return toMember(body.user);
  } catch (error) {
    if (error instanceof SlackApiError && error.code === "users_not_found") return null;
    throw error;
  }
}

export async function slackUserInfo(token: string, userId: string): Promise<SlackMember | null> {
  const { body } = await slackCall("users.info", token, { params: { user: userId } });
  return toMember(body.user);
}

// Posts a message; a member id as the channel sends it to that person's DM with the app (chat:write).
export async function slackPostMessage(
  token: string,
  message: { channel: string; text: string; blocks?: unknown[]; thread_ts?: string },
): Promise<{ channel: string | null; ts: string | null }> {
  const { body } = await slackCall("chat.postMessage", token, { json: { unfurl_links: false, ...message } });
  return {
    channel: typeof body.channel === "string" ? body.channel : null,
    ts: typeof body.ts === "string" ? body.ts : null,
  };
}

export function slackErrorMessage(error: unknown): string {
  const code = error instanceof SlackApiError ? error.code : "unreachable";
  if (code === "invalid_auth" || code === "not_authed" || code === "token_revoked" || code === "account_inactive") {
    return "Slack didn’t accept the app’s token. A workspace admin should copy the Bot User OAuth Token (xoxb-…) from the app’s OAuth & Permissions page and connect again.";
  }
  if (code === "missing_scope") {
    const needed = error instanceof SlackApiError && error.needed.length ? error.needed.join(", ") : null;
    return needed
      ? `The Slack app needs the ${needed} scope${error instanceof SlackApiError && error.needed.length > 1 ? "s" : ""}. A workspace admin should add it on the app’s OAuth & Permissions page and reinstall the app (Admin console → Integrations).`
      : "The Slack app is missing a scope. A workspace admin should reinstall it from Admin console → Integrations.";
  }
  if (code === "user_disabled") return "That Slack account is deactivated.";
  if (code === "user_not_found" || code === "users_not_found") return "Slack can’t find that account.";
  if (code === "cannot_dm_bot") return "That Slack account is a bot.";
  if (code === "ratelimited") return "Slack is busy. Try again in a minute.";
  if (code === "unreachable") return "Couldn’t reach Slack. Try again in a moment.";
  return `Slack said: ${code}`;
}

// Dec 3 batch 47 (note 16, outbound): a project's own channel. The app makes one (conversations.create;
// the app is its first member), or joins a public one it already lists (conversations.join), and reads a
// channel's state (conversations.info). Same rules as above: fixed host, no redirects, 10 s, error codes
// only — never the token.
async function slackPostJson(method: string, token: string, json: Record<string, unknown>) {
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(json),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !body) throw new SlackApiError(`http_${response.status}`);
  if (body.ok !== true) throw new SlackApiError(typeof body.error === "string" ? body.error : "unknown_error");
  return body;
}

export type SlackChannelState = SlackChannel & { is_member: boolean; is_archived: boolean };

function channelOf(body: Record<string, unknown>): SlackChannelState {
  const c = (body.channel ?? null) as Record<string, unknown> | null;
  if (!c || typeof c.id !== "string" || typeof c.name !== "string") throw new SlackApiError("unexpected_response");
  return {
    id: c.id,
    name: c.name,
    is_private: c.is_private === true,
    is_member: c.is_member === true,
    is_archived: c.is_archived === true,
  };
}

export async function slackCreateChannel(token: string, name: string, isPrivate: boolean): Promise<SlackChannelState> {
  return channelOf(await slackPostJson("conversations.create", token, { name, is_private: isPrivate }));
}

// Adds people to a channel (conversations.invite: groups:write for a private one). A private channel the app
// makes has the app as its only member until someone is invited; Slack lets nobody join it otherwise.
export async function slackInviteToChannel(token: string, channelId: string, userIds: string[]): Promise<void> {
  await slackPostJson("conversations.invite", token, { channel: channelId, users: userIds.join(",") });
}

export async function slackJoinChannel(token: string, channelId: string): Promise<SlackChannelState> {
  return channelOf(await slackPostJson("conversations.join", token, { channel: channelId }));
}

export async function slackChannelInfo(token: string, channelId: string): Promise<SlackChannelState> {
  const url = `https://slack.com/api/conversations.info?${new URLSearchParams({ channel: channelId }).toString()}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !body) throw new SlackApiError(`http_${response.status}`);
  if (body.ok !== true) throw new SlackApiError(typeof body.error === "string" ? body.error : "unknown_error");
  return channelOf(body);
}

// Plain words for what went wrong making, joining, or checking a project's channel.
export function slackChannelErrorMessage(error: unknown, isPrivate = false): string {
  const code = error instanceof SlackApiError ? error.code : "unreachable";
  if (code === "name_taken") {
    return "A channel with that name already exists. Pick it under “Use a channel you have”, or choose another name.";
  }
  if (code.startsWith("invalid_name")) return "Slack didn’t accept that name. Use lowercase letters, numbers, and hyphens.";
  if (code === "missing_scope") {
    return `The Slack app needs the ${isPrivate ? "groups:write" : "channels:manage"} permission. Ask a workspace admin to reinstall it from Admin console → Integrations.`;
  }
  if (code.startsWith("restricted_action")) {
    return "Your Slack workspace doesn’t let apps do that. Ask a Slack admin, or use a channel you already have.";
  }
  if (code === "channel_not_found") return "Slack can’t find that channel any more. Refresh the channels in Admin console → Integrations.";
  if (code === "is_archived") return "That channel is archived in Slack.";
  if (code === "method_not_supported_for_channel_type") return "Invite the app to that private channel first: /invite @ALHC Projects.";
  return slackErrorMessage(error);
}

// Dec 3 batch 47 (S10): a message only one person sees, in a channel (or a thread of it) — chat:write.
export async function slackPostEphemeral(
  token: string,
  message: { channel: string; user: string; text: string; thread_ts?: string },
): Promise<void> {
  await slackCall("chat.postEphemeral", token, { json: message });
}

// Dec 3 batch 47 (S10): a link to one message (for the task made from it); null when Slack won't say.
export async function slackPermalink(token: string, channel: string, messageTs: string): Promise<string | null> {
  const { body } = await slackCall("chat.getPermalink", token, { params: { channel, message_ts: messageTs } });
  return typeof body.permalink === "string" && body.permalink.startsWith("https://") ? body.permalink : null;
}

// Dec 3 batch 47 (S10): answers an interaction through its response_url (Slack's hooks host only).
export async function slackRespond(responseUrl: string, text: string): Promise<void> {
  if (!/^https:\/\/hooks\.slack\.com\//.test(responseUrl)) return;
  await fetch(responseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ response_type: "ephemeral", replace_original: false, text }),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
}
