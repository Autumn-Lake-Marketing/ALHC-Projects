// Dec 3 batch 47 (note 16, outbound): writes of a project's Slack channel. Every write goes through the
// caller's own context and a definer RPC that checks they're one of the project's Owners. Calls to Slack
// itself (conversations.create / join / info) are the adapter's; it hands their answers in. No Next.js here.
import type { ApiContext } from "../core/context";
import { check } from "../core/db";
import { invalid } from "../core/errors";
import { id } from "../core/validate";
import {
  SLACK_ACTIVITY_EVENTS,
  isSlackActivityEvent,
  parseProjectSlackChannel,
  type ProjectSlackChannel,
  type SlackActivityEvent,
} from "../../slack-channels";
import type { ProjectSlackChannelChoice, SlackChannelRef } from "./model";

const SLACK_ID = /^[A-Z0-9]{6,30}$/;

function eventsInput(events: readonly unknown[] | null | undefined): SlackActivityEvent[] | null {
  if (events == null) return null;
  if (!Array.isArray(events) || events.some((e) => !isSlackActivityEvent(e))) throw invalid("Unknown kind of activity");
  return SLACK_ACTIVITY_EVENTS.filter((e) => events.includes(e));
}

function channelRef(channel: SlackChannelRef) {
  if (!channel || typeof channel.id !== "string" || !SLACK_ID.test(channel.id)) throw invalid("That isn’t a Slack channel");
  const name = typeof channel.name === "string" ? channel.name.trim().replace(/^#/, "") : "";
  if (!name || name.length > 100) throw invalid("Name the Slack channel");
  return { id: channel.id, name, is_private: channel.isPrivate === true };
}

// Lists a channel the app just made as a workspace destination, from Slack's own answer to
// conversations.create (register_project_slack_channel is service role only: the adapter calls this with the
// service role's context, after the person's own context said they're one of the project's Owners; the
// database checks that person's role again). Answers the destination's id, to connect with
// setProjectSlackChannel. Never for a channel someone typed: shared destinations are workspace admins'.
export async function registerProjectSlackChannel(
  adminCtx: ApiContext,
  input: { projectId: string; profileId: string; channel: SlackChannelRef },
): Promise<string> {
  const result = await adminCtx.db.rpc("register_project_slack_channel", {
    target_project: id(input.projectId, "project"),
    acting_profile: id(input.profileId, "person"),
    channel: channelRef(input.channel),
  });
  check(result);
  if (typeof result.data !== "string") throw invalid("Slack channel not saved");
  return result.data;
}

// Connects a channel to the project (every kind of activity on, one thread per task, unless given).
export async function setProjectSlackChannel(
  ctx: ApiContext,
  projectId: string,
  choice: ProjectSlackChannelChoice,
  options: { events?: readonly unknown[] | null; threaded?: boolean | null } = {},
): Promise<ProjectSlackChannel> {
  const project = id(projectId, "project");
  const result = await ctx.db.rpc("set_project_slack_channel", {
    target_project: project,
    channel: { destination_id: id(choice.destinationId, "channel") },
    events: eventsInput(options.events),
    threaded: typeof options.threaded === "boolean" ? options.threaded : null,
  });
  check(result);
  const parsed = parseProjectSlackChannel(result.data);
  if (!parsed) throw invalid("Slack channel not saved");
  return parsed;
}

// What the connected channel posts: which kinds of activity, and whether each task gets one thread.
export async function updateProjectSlackActivity(
  ctx: ApiContext,
  projectId: string,
  input: { events?: readonly unknown[] | null; threaded?: boolean | null },
): Promise<ProjectSlackChannel> {
  const project = id(projectId, "project");
  const result = await ctx.db.rpc("set_project_slack_channel", {
    target_project: project,
    channel: null,
    events: eventsInput(input.events),
    threaded: typeof input.threaded === "boolean" ? input.threaded : null,
  });
  check(result);
  const parsed = parseProjectSlackChannel(result.data);
  if (!parsed) throw invalid("Slack channel not saved");
  return parsed;
}

// Stops the project posting to its channel (the channel and its threads stay in Slack).
export async function clearProjectSlackChannel(ctx: ApiContext, projectId: string): Promise<void> {
  const project = id(projectId, "project");
  check(await ctx.db.rpc("clear_project_slack_channel", { target_project: project }));
}
