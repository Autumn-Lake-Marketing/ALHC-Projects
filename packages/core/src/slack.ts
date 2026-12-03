import type { Json } from "./supabase/database.types";

// Nov 2 notes (batch 14, 105): Slack is connected once per workspace (Admin console → Integrations), then
// each project (Settings → Integrations) and each Send Slack message action picks where messages go. Mirrors
// slack_settings() / manage_slack_workspace() in 20261102020000_nov2_batch14_a.sql.
//
//   channel   a channel the workspace's connected Slack app posts to (chat.postMessage with its bot token)
//   webhook   a Slack incoming webhook saved at workspace level (every project's old webhook was copied in)
export type SlackDestinationKind = "channel" | "webhook";

export type SlackDestination = {
  id: string;
  kind: SlackDestinationKind;
  name: string;
  isPrivate: boolean;
  // A webhook's redacted hint (host + last 4 characters); null for a channel.
  hint: string | null;
  // A channel posts only while the app is connected.
  available: boolean;
};

// Dec 3 batch 47 (note 15): the signed-in person's own Slack link. `broken` is why Slack can't reach them
// any more (a Slack error code such as user_disabled, or "other_workspace" when the workspace's Slack app now
// belongs to another Slack workspace); null while it works.
export type SlackLink = {
  slackUserId: string;
  displayName: string | null;
  linkedAt: string | null;
  broken: string | null;
};

export type SlackSettings = {
  connected: boolean;
  teamName: string | null;
  connectedAt: string | null;
  channelsRefreshedAt: string | null;
  destinations: SlackDestination[];
  // Workspace admins only: projects still posting through a webhook of their own.
  legacyProjects: number | null;
  // Dec 3 batch 47: the signed-in person's own link (null = not linked).
  me: SlackLink | null;
  // Workspace admins only (null for everyone else): the Slack setup checklist's facts.
  linkedPeople: number | null;
  grantedScopes: string[] | null;
  missingScopes: string[] | null;
  lastEventAt: string | null;
  connectionBroken: string | null;
};

export const NO_SLACK: SlackSettings = {
  connected: false,
  teamName: null,
  connectedAt: null,
  channelsRefreshedAt: null,
  destinations: [],
  legacyProjects: null,
  me: null,
  linkedPeople: null,
  grantedScopes: null,
  missingScopes: null,
  lastEventAt: null,
  connectionBroken: null,
};

const str = (v: unknown) => (typeof v === "string" ? v : null);
const strings = (v: unknown): string[] | null =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null;

function parseLink(v: unknown): SlackLink | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.slack_user_id !== "string") return null;
  return { slackUserId: o.slack_user_id, displayName: str(o.display_name), linkedAt: str(o.linked_at), broken: str(o.broken) };
}

export function parseSlackSettings(value: Json | null | undefined): SlackSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return NO_SLACK;
  const r = value as Record<string, unknown>;
  const destinations: SlackDestination[] = [];
  for (const d of Array.isArray(r.destinations) ? r.destinations : []) {
    if (!d || typeof d !== "object") continue;
    const o = d as Record<string, unknown>;
    if (typeof o.id !== "string" || typeof o.name !== "string") continue;
    destinations.push({
      id: o.id,
      kind: o.kind === "channel" ? "channel" : "webhook",
      name: o.name,
      isPrivate: o.is_private === true,
      hint: str(o.hint),
      available: o.available !== false,
    });
  }
  return {
    connected: r.connected === true,
    teamName: str(r.team_name),
    connectedAt: str(r.connected_at),
    channelsRefreshedAt: str(r.channels_refreshed_at),
    destinations,
    legacyProjects: typeof r.legacy_projects === "number" ? r.legacy_projects : null,
    me: parseLink(r.me),
    linkedPeople: typeof r.linked_people === "number" ? r.linked_people : null,
    grantedScopes: strings(r.granted_scopes),
    missingScopes: strings(r.missing_scopes),
    lastEventAt: str(r.last_event_at),
    connectionBroken: str(r.connection_broken),
  };
}

// "#design" for a channel, "Marketing (webhook)" for a saved webhook.
export function destinationLabel(d: Pick<SlackDestination, "kind" | "name">) {
  return d.kind === "channel" ? `#${d.name.replace(/^#/, "")}` : d.name;
}

export const SLACK_TOKEN_PATTERN = /^xox[bp]-[A-Za-z0-9-]{10,250}$/;
export function slackTokenProblem(token: string): string | null {
  const t = token.trim();
  if (!t) return "Paste the app’s Bot User OAuth Token.";
  return SLACK_TOKEN_PATTERN.test(t) ? null : "That isn’t a Slack bot token (it starts with xoxb-).";
}

export const SLACK_WEBHOOK_PATTERN = /^https:\/\/hooks\.slack\.com\/[A-Za-z0-9/_-]{10,300}$/;

// The Web API endpoint channel deliveries go to (the drain reads Slack's own ok / error from it).
export const SLACK_POST_MESSAGE_URL = "https://slack.com/api/chat.postMessage";
export const isSlackWebApi = (url: string) => url === SLACK_POST_MESSAGE_URL;

// Slack answers 200 with { ok: false, error } when a post didn't go through. A readable reason.
export function slackApiError(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { ok?: unknown; error?: unknown };
    if (parsed.ok === true) return null;
    const code = typeof parsed.error === "string" ? parsed.error : "unknown_error";
    const reasons: Record<string, string> = {
      not_in_channel: "the Slack app isn’t in that channel (invite it, or give it chat:write.public)",
      channel_not_found: "the channel no longer exists or the app can’t see it",
      invalid_auth: "Slack no longer accepts the app’s token (reconnect Slack)",
      token_revoked: "the Slack app was removed (reconnect Slack)",
      account_inactive: "the Slack app was removed (reconnect Slack)",
      is_archived: "the channel is archived",
      ratelimited: "Slack is rate limiting the app",
    };
    return `Slack: ${reasons[code] ?? code}`;
  } catch {
    return "Slack: unexpected response";
  }
}

// Dec 3 batch 47: every scope the app's bot token needs. The first four were there from the start (post,
// channel list); the rest are for personal links and DMs (users:read, users:read.email; chat:write sends the
// DM itself), project channels (channels:manage, groups:write, channels:join), thread replies coming back
// (channels:history, groups:history), and the "Create task in ALHC" message shortcut (commands). Not
// needed: im:write (chat.postMessage to a member id opens the app's DM by itself).
export const SLACK_REQUIRED_SCOPES = [
  "chat:write",
  "chat:write.public",
  "channels:read",
  "groups:read",
  "users:read",
  "users:read.email",
  "channels:manage",
  "groups:write",
  "channels:join",
  "channels:history",
  "groups:history",
  "commands",
] as const;

// What linking someone's Slack needs: finding them by email and DMing them a code.
export const SLACK_LINK_SCOPES = ["users:read", "users:read.email", "chat:write"] as const;

const SCOPE_NAME = /^[a-z][a-z0-9:._-]{0,59}$/;

// Slack's x-oauth-scopes header ("chat:write,channels:read") → the list, cleaned and sorted. Null when the
// header isn't there.
export function parseSlackScopes(header: string | null | undefined): string[] | null {
  if (typeof header !== "string") return null;
  const names = header
    .split(",")
    .map((s) => s.trim())
    .filter((s) => SCOPE_NAME.test(s));
  return [...new Set(names)].sort();
}

// Slack's "needed" on a missing_scope error: one scope or a comma-separated list.
export const parseNeededScopes = (needed: unknown): string[] =>
  typeof needed === "string" ? (parseSlackScopes(needed) ?? []) : [];

// The required scopes a token doesn't have (plus any Slack itself said were missing), in the order above.
export function missingSlackScopes(
  granted: readonly string[] | null,
  reported: readonly string[] | null = null,
  required: readonly string[] = SLACK_REQUIRED_SCOPES,
): string[] {
  const have = new Set(granted ?? []);
  const out = required.filter((s) => !have.has(s));
  for (const s of reported ?? []) if (!out.includes(s) && !have.has(s)) out.push(s);
  return out;
}

const trimSlash = (origin: string) => origin.replace(/\/+$/, "");

// Where Slack sends its signed requests (the routes are batch 47's second wave).
export const slackEventsUrl = (origin: string) => `${trimSlash(origin)}/api/slack/events`;
export const slackInteractivityUrl = (origin: string) => `${trimSlash(origin)}/api/slack/interactivity`;

export const SLACK_SHORTCUT_CALLBACK = "alhc_create_task";

export type SlackManifestOptions = { origin?: string | null; events?: boolean };

// The Slack app to create once (api.slack.com → Create New App → From a manifest). chat:write.public lets
// it post to public channels it hasn't been invited to; App Home's Messages tab is where its DMs show.
// With the app's address (`origin`) the manifest also turns on interactivity (Slack sends button presses
// and the "Create task in ALHC" message shortcut there; a shortcut needs it), and with `events` the
// thread-reply events (Slack checks that URL when the app is saved, so only once the server can answer:
// the signing secret is set).
export function slackAppManifest(appName = "ALHC Projects", options: SlackManifestOptions = {}) {
  const origin = options.origin ? trimSlash(options.origin) : null;
  const features: Record<string, unknown> = {
    app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: true },
    bot_user: { display_name: appName, always_online: false },
  };
  const settings: Record<string, unknown> = {
    org_deploy_enabled: false,
    socket_mode_enabled: false,
    token_rotation_enabled: false,
  };
  if (origin) {
    features.shortcuts = [
      {
        name: "Create task in ALHC",
        type: "message",
        callback_id: SLACK_SHORTCUT_CALLBACK,
        description: "Make an ALHC Projects task from this message",
      },
    ];
    settings.interactivity = { is_enabled: true, request_url: slackInteractivityUrl(origin) };
    if (options.events) {
      settings.event_subscriptions = {
        request_url: slackEventsUrl(origin),
        bot_events: ["message.channels", "message.groups"],
      };
    }
  }
  return {
    display_information: { name: appName, description: "Task updates from ALHC Projects" },
    features,
    oauth_config: { scopes: { bot: [...SLACK_REQUIRED_SCOPES] } },
    settings,
  };
}

export function slackManifestUrl(appName?: string, options: SlackManifestOptions = {}) {
  return `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(slackAppManifest(appName, options)))}`;
}

// ---------------------------------------------------------------------------------------------------------
// Dec 3 batch 47 (note 15): linking your own Slack account (Settings → Notifications).

export const SLACK_LINK_CODE_PATTERN = /^[0-9]{6}$/;
export const SLACK_LINK_CODE_MINUTES = 15;
export const SLACK_LINK_TRIES = 5;
// How long "Send a new code" waits after a code went out.
export const SLACK_RESEND_SECONDS = 60;

// Digits only (spaces and dashes people paste are dropped), at most 6.
export const cleanSlackLinkCode = (raw: string) => raw.replace(/[^0-9]/g, "").slice(0, 6);

export function slackLinkCodeProblem(code: string): string | null {
  return SLACK_LINK_CODE_PATTERN.test(code) ? null : "Enter the 6-digit code from Slack.";
}

export const SLACK_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function slackEmailProblem(email: string): string | null {
  const t = email.trim();
  if (!t) return "Type the email you use in Slack.";
  return SLACK_EMAIL_PATTERN.test(t) && t.length <= 320 ? null : "That isn’t an email address.";
}

// The DM with the code. Plain words; nothing but the code.
export function slackLinkCodeMessage(code: string) {
  return `Your ALHC Projects code is ${code}. It expires in ${SLACK_LINK_CODE_MINUTES} minutes. If you didn’t ask for it, ignore this message.`;
}

// confirm_slack_link's answer.
export type SlackLinkStatus = "linked" | "wrong_code" | "too_many" | "expired" | "no_request" | "not_connected" | "taken";

export type SlackLinkConfirmation = { status: SlackLinkStatus; triesLeft: number | null; link: SlackLink | null };

const LINK_STATUSES: readonly SlackLinkStatus[] = [
  "linked",
  "wrong_code",
  "too_many",
  "expired",
  "no_request",
  "not_connected",
  "taken",
];

export function parseSlackLinkConfirmation(value: unknown): SlackLinkConfirmation {
  const r = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const status = LINK_STATUSES.includes(r.status as SlackLinkStatus) ? (r.status as SlackLinkStatus) : "no_request";
  return {
    status,
    triesLeft: typeof r.tries_left === "number" ? r.tries_left : null,
    link:
      status === "linked" && typeof r.slack_user_id === "string"
        ? { slackUserId: r.slack_user_id, displayName: str(r.display_name), linkedAt: str(r.linked_at), broken: null }
        : null,
  };
}

// What to say for an answer, and whether the person has to ask for a new code.
export function slackLinkStatusMessage(c: Pick<SlackLinkConfirmation, "status" | "triesLeft">): {
  message: string;
  restart: boolean;
} {
  switch (c.status) {
    case "linked":
      return { message: "Slack connected.", restart: false };
    case "wrong_code":
      return {
        message:
          c.triesLeft === null
            ? "That code isn’t right."
            : `That code isn’t right. ${c.triesLeft} ${c.triesLeft === 1 ? "try" : "tries"} left.`,
        restart: false,
      };
    case "too_many":
      return { message: "Too many wrong tries. Send a new code.", restart: true };
    case "expired":
      return { message: `That code expired (codes last ${SLACK_LINK_CODE_MINUTES} minutes). Send a new one.`, restart: true };
    case "not_connected":
      return { message: "The workspace’s Slack connection changed. Try again.", restart: true };
    case "taken":
      return { message: "That Slack account is already connected to someone else here.", restart: true };
    default:
      return { message: "That code is no longer open. Send a new one.", restart: true };
  }
}

// Why a link stopped working, in plain words.
export function slackLinkBrokenMessage(reason: string | null): string | null {
  if (!reason) return null;
  if (reason === "other_workspace") return "The workspace’s Slack app now belongs to another Slack workspace.";
  if (reason === "user_disabled" || reason === "account_inactive") return "Your Slack account was deactivated.";
  if (reason === "user_not_found" || reason === "users_not_found" || reason === "channel_not_found") {
    return "Slack can’t find your account any more.";
  }
  if (reason === "cannot_dm_bot") return "That Slack account is a bot.";
  return `Slack said: ${reason}`;
}

// startSlackLink's answer: a code went out (to whom, by their Slack name), or the person's sign-in email
// isn't in Slack and they should type the one they use there.
export type SlackLinkStart = { sentTo?: string | null; needsEmail?: true; triedEmail?: string | null };

// ---------------------------------------------------------------------------------------------------------
// Dec 3 batch 47: the Admin console's "Slack setup" checklist.

export type SlackSetupState = "done" | "todo" | "unknown" | "info";

export type SlackSetupItem = {
  key: "connected" | "scopes" | "signing_secret" | "request_urls" | "people";
  label: string;
  state: SlackSetupState;
  detail: string;
  missing?: string[];
  urls?: { label: string; url: string }[];
};

export function slackSetupChecklist(
  settings: Pick<
    SlackSettings,
    "connected" | "teamName" | "grantedScopes" | "missingScopes" | "linkedPeople" | "lastEventAt" | "connectionBroken"
  >,
  env: { signingSecretSet: boolean; origin: string | null },
): SlackSetupItem[] {
  const items: SlackSetupItem[] = [];
  items.push({
    key: "connected",
    label: "Workspace connected",
    state: settings.connected && !settings.connectionBroken ? "done" : "todo",
    detail: !settings.connected
      ? "Connect the Slack app above."
      : settings.connectionBroken
        ? `Slack stopped accepting the app’s token (${settings.connectionBroken}). Connect it again.`
        : `Connected to ${settings.teamName ?? "your Slack workspace"}.`,
  });
  const unchecked = settings.grantedScopes === null && !settings.missingScopes?.length;
  const missing = missingSlackScopes(settings.grantedScopes, settings.missingScopes);
  items.push({
    key: "scopes",
    label: "The app has every scope it needs",
    state: !settings.connected ? "todo" : unchecked ? "unknown" : missing.length ? "todo" : "done",
    detail: !settings.connected
      ? "Checked once Slack is connected."
      : unchecked
        ? "Not checked yet. Choose Refresh channels to check."
        : missing.length
          ? "Add these on the app’s OAuth & Permissions page (or paste the new manifest), then reinstall the app."
          : "All set.",
    missing: settings.connected && !unchecked && missing.length ? missing : undefined,
  });
  items.push({
    key: "signing_secret",
    label: "Signing secret",
    state: env.signingSecretSet ? "done" : "todo",
    detail: env.signingSecretSet
      ? "Set. Messages from Slack are checked with it."
      : "Ask whoever manages the Vercel project to add SLACK_SIGNING_SECRET (from the app’s Basic Information → Signing Secret).",
  });
  if (env.origin) {
    items.push({
      key: "request_urls",
      label: "Request URLs",
      state: "info",
      detail:
        "Paste these into the Slack app: Interactivity & Shortcuts, and Event Subscriptions (bot events message.channels and message.groups).",
      urls: [
        { label: "Interactivity request URL", url: slackInteractivityUrl(env.origin) },
        { label: "Event Subscriptions request URL", url: slackEventsUrl(env.origin) },
      ],
    });
  }
  const people = settings.linkedPeople ?? 0;
  items.push({
    key: "people",
    label: "People who linked their Slack",
    state: "info",
    detail: `${people} ${people === 1 ? "person has" : "people have"} linked their Slack (Settings → Notifications).`,
  });
  return items;
}
