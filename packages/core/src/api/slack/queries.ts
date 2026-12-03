// Big move 1: the slack area's reads (Nov 2 notes, batch 14, 105). Every read runs as the caller through
// ctx.db; no Next.js here.
import { read, type ApiContext } from "../core/context";
import { check } from "../core/db";
import { ApiError, forbidden } from "../core/errors";
import { NO_SLACK, parseSlackSettings, type SlackSettings } from "../../slack";

// Slack connected or not and the destinations' names (slack_settings: never a token or URL). A database
// error reads as "not connected".
export const loadSlackSettings = read(async (ctx: ApiContext): Promise<SlackSettings> => {
  const supabase = ctx.db;
  const { data, error } = await supabase.rpc("slack_settings");
  if (error) return NO_SLACK;
  return parseSlackSettings(data);
});

// Refreshing channels: the database says whether the caller is a workspace admin (an error reads as no)
// before anyone reads the bot token.
export async function requireSlackAdmin(ctx: ApiContext): Promise<void> {
  const supabase = ctx.db;
  const { data: isAdmin } = await supabase.rpc("is_workspace_admin", {});
  if (isAdmin !== true) throw forbidden("Only workspace admins manage Slack");
}

// The workspace's bot token (slack_bot_token is service_role only: the adapter calls this with the service
// role's context, and only after requireSlackAdmin passed with the person's own).
// A failed read (the database or the network) is that error, never "not connected": background senders
// retry it instead of giving up on what they were sending.
export async function getSlackBotToken(ctx: ApiContext): Promise<string> {
  const result = await ctx.db.rpc("slack_bot_token", {});
  check(result);
  const token = result.data;
  if (typeof token !== "string" || !token) throw new ApiError("not_found", "Connect Slack first");
  return token;
}

// Dec 3 batch 47 (note 15): whether the signed-in person may link their Slack (on the allowlist, and the
// workspace's Slack app connected). An error reads as no.
export async function slackLinkAllowed(ctx: ApiContext): Promise<boolean> {
  const { data, error } = await ctx.db.rpc("slack_link_allowed", {});
  return !error && data === true;
}
