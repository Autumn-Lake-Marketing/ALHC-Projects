// Big move 1: the slack area's writes (Nov 2 notes, batch 14, 105: Slack connected once per workspace).
// Every write goes through the caller's own context and a definer RPC that checks their role (workspace
// admins for the connection and destinations, project Admins for a project's channel). Calls to Slack
// itself (auth.test, conversations.list) are the adapter's; it hands their answers in. No Next.js here.
import type { ApiContext } from "../core/context";
import { check } from "../core/db";
import { invalid } from "../core/errors";
import { id } from "../core/validate";
import type { SlackChannelInput, SlackIdentity, SlackMemberInput } from "./model";
import {
  SLACK_LINK_CODE_PATTERN,
  SLACK_WEBHOOK_PATTERN,
  parseSlackLinkConfirmation,
  slackLinkCodeProblem,
  slackTokenProblem,
  type SlackLinkConfirmation,
} from "../../slack";

const channelsJson = (channels: SlackChannelInput[]) => channels.map((c) => ({ id: c.id, name: c.name, is_private: c.is_private }));

// Dec 3 batch 47: the token's scopes, when Slack said them (an older caller sends none: left as they were).
const scopesJson = (scopes: string[] | null | undefined) => (Array.isArray(scopes) ? { scopes: scopes.slice(0, 100) } : {});

// Saves the connection (the token Slack accepted, who it belongs to, and the channels it sees). Answers how
// many channels the database kept.
export async function connectSlack(
  ctx: ApiContext,
  input: { token: string; identity: SlackIdentity; channels: SlackChannelInput[] },
): Promise<{ channels: number }> {
  const clean = typeof input.token === "string" ? input.token.trim() : "";
  const problem = slackTokenProblem(clean);
  if (problem) throw invalid(problem);
  const { identity, channels } = input;
  const supabase = ctx.db;
  const result = await supabase.rpc("manage_slack_workspace", {
    slack_action: "connect",
    payload: {
      token: clean,
      team_id: identity.teamId,
      team_name: identity.teamName,
      bot_user_id: identity.botUserId,
      channels: channelsJson(channels),
      ...scopesJson(identity.scopes),
    },
  });
  check(result);
  const data = result.data;
  const count = data && typeof data === "object" && !Array.isArray(data) ? (data as { channels?: unknown }).channels : null;
  return { channels: typeof count === "number" ? count : channels.length };
}

// Replaces the saved channel list ("Refresh channels"). Answers how many channels Slack listed.
export async function syncSlackChannels(
  ctx: ApiContext,
  channels: SlackChannelInput[],
  scopes?: string[] | null,
): Promise<{ channels: number }> {
  const supabase = ctx.db;
  check(
    await supabase.rpc("manage_slack_workspace", {
      slack_action: "sync_channels",
      payload: { channels: channelsJson(channels), ...scopesJson(scopes) },
    }),
  );
  return { channels: channels.length };
}

export async function disconnectSlack(ctx: ApiContext): Promise<void> {
  const supabase = ctx.db;
  check(await supabase.rpc("manage_slack_workspace", { slack_action: "disconnect", payload: {} }));
}

export async function addSlackWebhookDestination(ctx: ApiContext, name: string, url: string): Promise<void> {
  const cleanName = typeof name === "string" ? name.trim() : "";
  const cleanUrl = typeof url === "string" ? url.trim() : "";
  if (!cleanName) throw invalid("Name the channel this webhook posts to");
  if (!SLACK_WEBHOOK_PATTERN.test(cleanUrl)) throw invalid("Paste a Slack incoming webhook URL (https://hooks.slack.com/…)");
  const supabase = ctx.db;
  check(
    await supabase.rpc("manage_slack_workspace", {
      slack_action: "add_webhook",
      payload: { name: cleanName.slice(0, 100), url: cleanUrl },
    }),
  );
}

export async function renameSlackDestination(ctx: ApiContext, destinationId: string, name: string): Promise<void> {
  const destination = id(destinationId, "destination");
  const supabase = ctx.db;
  check(
    await supabase.rpc("manage_slack_workspace", {
      slack_action: "rename",
      payload: { id: destination, name: typeof name === "string" ? name.trim().slice(0, 100) : "" },
    }),
  );
}

export async function removeSlackDestination(ctx: ApiContext, destinationId: string): Promise<void> {
  const destination = id(destinationId, "destination");
  const supabase = ctx.db;
  check(await supabase.rpc("manage_slack_workspace", { slack_action: "remove", payload: { id: destination } }));
}

// A project's Slack channel (Settings → Integrations; project Admins and Owners).
export async function setProjectSlackDestination(
  ctx: ApiContext,
  projectId: string,
  destinationId: string | null,
): Promise<void> {
  const project = id(projectId);
  const destination = destinationId === null ? null : id(destinationId);
  const supabase = ctx.db;
  check(
    await supabase.rpc("set_project_slack_destination", {
      target_project: project,
      destination,
    }),
  );
}

// ---------------------------------------------------------------------------------------------------------
// Dec 3 batch 47 (note 15): personal Slack links.

const SLACK_MEMBER_ID = /^[UW][A-Z0-9]{2,40}$/;
const SLACK_TEAM_ID = /^[A-Z0-9]{2,40}$/;

// A new one-time code for a person the adapter found in Slack (begin_slack_link is service role only: the
// adapter calls this with the service role's context, after the person's own context said they may link).
// The database keeps only the code's hash. Answers the request's id (to take it back if the DM fails).
export async function beginSlackLink(
  adminCtx: ApiContext,
  input: { profileId: string; member: SlackMemberInput; code: string },
): Promise<string> {
  const profile = id(input.profileId, "person");
  if (!SLACK_LINK_CODE_PATTERN.test(input.code)) throw invalid("A link code is 6 numbers");
  if (!SLACK_MEMBER_ID.test(input.member.slackUserId) || !SLACK_TEAM_ID.test(input.member.slackTeamId)) {
    throw invalid("Slack didn’t give a usable member id");
  }
  const result = await adminCtx.db.rpc("begin_slack_link", {
    target_profile: profile,
    slack_team: input.member.slackTeamId,
    slack_user: input.member.slackUserId,
    link_name: input.member.displayName ? input.member.displayName.slice(0, 200) : null,
    link_email: input.member.email ? input.member.email.slice(0, 320) : null,
    link_code: input.code,
  });
  check(result);
  if (typeof result.data !== "string") throw invalid("Couldn’t start linking. Try again.");
  return result.data;
}

// Counts one email look-up in Slack for a person, before the adapter asks Slack (note_slack_link_lookup is
// service role only; 10 an hour per person: past that it's refused, so nobody can test addresses at will).
export async function noteSlackLinkLookup(adminCtx: ApiContext, profileId: string): Promise<void> {
  check(await adminCtx.db.rpc("note_slack_link_lookup", { target_profile: id(profileId, "person") }));
}

export async function cancelSlackLinkRequest(adminCtx: ApiContext, requestId: string): Promise<void> {
  check(await adminCtx.db.rpc("cancel_slack_link_request", { request: id(requestId, "request") }));
}

// The signed-in person types the code from Slack. A wrong, expired, or used-up code is an answer (the try
// is counted), not an error.
export async function confirmSlackLink(ctx: ApiContext, code: string): Promise<SlackLinkConfirmation> {
  const clean = typeof code === "string" ? code.replace(/[^0-9]/g, "") : "";
  const problem = slackLinkCodeProblem(clean);
  if (problem) throw invalid(problem);
  const result = await ctx.db.rpc("confirm_slack_link", { link_code: clean });
  check(result);
  return parseSlackLinkConfirmation(result.data);
}

// Unlink: the signed-in person's link ends. Answers whether there was one.
export async function unlinkSlack(ctx: ApiContext): Promise<{ unlinked: boolean }> {
  const result = await ctx.db.rpc("unlink_slack", {});
  check(result);
  return { unlinked: result.data === true };
}
