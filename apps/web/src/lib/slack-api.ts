import "server-only";

// Nov 2 notes (batch 14, 105): the two Slack Web API reads the app makes with the workspace's bot token
// (auth.test when connecting, conversations.list for the channel picker). Fixed host, no redirects, 10 s.
// Errors carry Slack's error code only — never the token.
export type SlackChannel = { id: string; name: string; is_private: boolean };

async function slackGet(method: string, token: string, params: Record<string, string> = {}) {
  const url = `https://slack.com/api/${method}?${new URLSearchParams(params).toString()}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !body) throw new SlackApiError(`http_${response.status}`);
  if (body.ok !== true) throw new SlackApiError(typeof body.error === "string" ? body.error : "unknown_error");
  return body;
}

export class SlackApiError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export async function slackAuthTest(token: string) {
  const body = await slackGet("auth.test", token);
  return {
    teamId: typeof body.team_id === "string" ? body.team_id : null,
    teamName: typeof body.team === "string" ? body.team : null,
    botUserId: typeof body.user_id === "string" ? body.user_id : null,
  };
}

// Public channels and the private ones the app was invited to (archived ones left out), ≤ 5,000.
export async function slackListChannels(token: string): Promise<SlackChannel[]> {
  const out: SlackChannel[] = [];
  let cursor = "";
  for (let page = 0; page < 5; page++) {
    const body = await slackGet("conversations.list", token, {
      types: "public_channel,private_channel",
      exclude_archived: "true",
      limit: "1000",
      ...(cursor ? { cursor } : {}),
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

export function slackErrorMessage(error: unknown): string {
  const code = error instanceof SlackApiError ? error.code : "unreachable";
  if (code === "invalid_auth" || code === "not_authed" || code === "token_revoked" || code === "account_inactive") {
    return "Slack didn’t accept that token. Copy the Bot User OAuth Token (xoxb-…) from the app’s OAuth & Permissions page.";
  }
  if (code === "missing_scope") return "The Slack app needs the channels:read, groups:read, and chat:write scopes. Reinstall it with them.";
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
