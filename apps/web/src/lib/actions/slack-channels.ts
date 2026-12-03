"use server";
// Dec 3 batch 47 (note 16, outbound): a project's own Slack channel, thin wrappers around
// packages/core/src/api/slack-channels/mutations.ts.
//
// Only the project's Owners connect a channel: the database says so (can_manage_project_slack) before the
// workspace's bot token is read with the service role, and again when the channel is saved
// (set_project_slack_channel). Calls to Slack itself (src/lib/slack-api.ts) stay here.
import { ApiError } from "@alhc/core/api/core/errors";
import type { ActionResult } from "@alhc/core/api/core/result";
import type { ApiContext } from "@alhc/core/api/core/context";
import * as channelApi from "@alhc/core/api/slack-channels/mutations";
import * as channelQueries from "@alhc/core/api/slack-channels/queries";
import { getSignedInUser } from "@alhc/core/api/auth/queries";
import { getSlackBotToken, loadSlackSettings } from "@alhc/core/api/slack/queries";
import type { ProjectSlackChannel } from "@alhc/core/slack-channels";
import { slackChannelNameProblem } from "@alhc/core/slack-channels";
import { runWith, type RunOptions } from "@/lib/server/action";
import { adminContext } from "@/lib/server/context";
import {
  slackChannelErrorMessage,
  slackChannelInfo,
  slackCreateChannel,
  slackInviteToChannel,
  slackJoinChannel,
} from "@/lib/slack-api";

type ChannelResult = ActionResult & { channel?: ProjectSlackChannel | null; warning?: string };

// A project's channel shows on its Settings → Integrations page; a made channel joins the workspace's list
// (Admin console and every project's channel pickers).
const changed = (projectId: string): RunOptions => ({
  refresh: false,
  deliver: false,
  revalidate: [[`/projects/${projectId}/settings/integrations`], ["/admin/integrations"]],
});

// The bot token, for the person's own Slack call, only once the database said they're one of the
// project's Owners.
async function ownerToken(ctx: ApiContext, projectId: string): Promise<string> {
  if (!(await channelQueries.canManageProjectSlack(ctx, projectId))) {
    throw new ApiError("forbidden", "Only the project’s Owners connect a Slack channel");
  }
  const admin = adminContext();
  if (!admin) throw new ApiError("failed", "Connecting a channel needs the server’s service key.");
  return getSlackBotToken(admin);
}

// Makes a new Slack channel for the project (the app is its first member) and connects it. A private channel
// has only the app in it until someone is invited, and Slack lets nobody join it otherwise, so the app
// invites the person making it (their own Slack link; a private channel needs one). The made channel is
// listed as a workspace destination from Slack's own answer (service role), never from the caller's input.
export async function createProjectSlackChannel(projectId: string, name: string, isPrivate: boolean): Promise<ChannelResult> {
  const clean = typeof name === "string" ? name.trim().replace(/^#/, "") : "";
  const problem = slackChannelNameProblem(clean);
  if (problem) return { error: problem };
  const makePrivate = isPrivate === true;
  return runWith(async (ctx) => {
    const user = await getSignedInUser(ctx);
    if (!user) throw new ApiError("unauthenticated", "Sign in first");
    let slackMember: string | null = null;
    if (makePrivate) {
      const me = (await loadSlackSettings(ctx)).me;
      if (!me || me.broken) {
        throw new ApiError(
          "invalid",
          "To make a private channel, link your Slack account first (Settings → Notifications). The app adds you to it.",
        );
      }
      slackMember = me.slackUserId;
    }
    const token = await ownerToken(ctx, projectId);
    const admin = adminContext();
    if (!admin) throw new ApiError("failed", "Connecting a channel needs the server’s service key.");
    let made;
    try {
      made = await slackCreateChannel(token, clean, makePrivate);
    } catch (error) {
      throw new ApiError("failed", slackChannelErrorMessage(error, makePrivate));
    }
    let warning: string | undefined;
    if (slackMember) {
      try {
        await slackInviteToChannel(token, made.id, [slackMember]);
      } catch {
        warning = `Made #${made.name}, but Slack wouldn’t add you to it. Only the app is in it: ask a Slack admin to add you.`;
      }
    }
    const destinationId = await channelApi.registerProjectSlackChannel(admin, {
      projectId,
      profileId: user.id,
      channel: { id: made.id, name: made.name, isPrivate: made.is_private },
    });
    const channel = await channelApi.setProjectSlackChannel(ctx, projectId, { destinationId });
    return { channel, warning };
  }, changed(projectId));
}

// Connects a channel the workspace's app already lists. A public channel the app isn't in yet is joined
// (posting works without it through chat:write.public, but replies in threads read better from a member);
// a private one must have invited the app (that's how it's on the list).
export async function linkProjectSlackChannel(projectId: string, destinationId: string): Promise<ChannelResult> {
  return runWith(async (ctx) => {
    const token = await ownerToken(ctx, projectId);
    const channel = await channelApi.setProjectSlackChannel(ctx, projectId, { destinationId });
    try {
      const state = await slackChannelInfo(token, channel.channel.id);
      if (state.is_archived) {
        await channelApi.clearProjectSlackChannel(ctx, projectId);
        throw new ApiError("failed", "That channel is archived in Slack.");
      }
      if (!state.is_member && !state.is_private) await slackJoinChannel(token, state.id).catch(() => null);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      // Slack couldn't say (an older app without channels:join, a passing failure): the posts will tell.
    }
    return { channel };
  }, changed(projectId));
}

// Which kinds of activity the channel posts, and whether each task gets one thread.
export async function updateProjectSlackActivity(
  projectId: string,
  input: { events?: string[]; threaded?: boolean },
): Promise<ChannelResult> {
  return runWith(async (ctx) => ({ channel: await channelApi.updateProjectSlackActivity(ctx, projectId, input) }), changed(projectId));
}

// Stops the project posting to its channel (the channel stays in Slack).
export async function unlinkProjectSlackChannel(projectId: string): Promise<ChannelResult> {
  return runWith(async (ctx) => {
    await channelApi.clearProjectSlackChannel(ctx, projectId);
    return { channel: null };
  }, changed(projectId));
}
