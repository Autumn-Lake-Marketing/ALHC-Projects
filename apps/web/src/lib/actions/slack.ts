"use server";
// Big move 1: the slack area's Server Actions, thin wrappers around packages/core/src/api/slack/mutations.ts.
//
// Nov 2 notes (batch 14, 105): Slack connected once per workspace. Every write goes through the signed-in
// person's own client and a definer RPC that checks their role (workspace admins for the connection and
// destinations, project Admins for a project's channel). The only service-role read is the bot token for
// "Refresh channels", and only after the database said the caller is a workspace admin. Calls to Slack
// itself (src/lib/slack-api.ts) stay here; their answers are handed to the layer.
import { randomInt } from "node:crypto";
import { getSignedInUser } from "@alhc/core/api/auth/queries";
import { ApiError } from "@alhc/core/api/core/errors";
import type { ActionResult } from "@alhc/core/api/core/result";
import type { SlackChannelInput, SlackIdentity } from "@alhc/core/api/slack/model";
import * as slackApi from "@alhc/core/api/slack/mutations";
import * as slackQueries from "@alhc/core/api/slack/queries";
import { run, runWith, type RunOptions } from "@/lib/server/action";
import { actionContext, adminContext } from "@/lib/server/context";
import {
  slackEmailProblem,
  slackLinkCodeMessage,
  slackTokenProblem,
  type SlackLinkConfirmation,
  type SlackLinkStart,
  type SlackSettings,
} from "@alhc/core/slack";
import {
  slackAuthTest,
  slackErrorMessage,
  slackListChannels,
  slackLookupByEmail,
  slackPostMessage,
} from "@/lib/slack-api";

// What a workspace Slack change makes stale: the Admin console's page and every project page (their
// Settings → Integrations and automation builders list the destinations). Nothing to deliver.
const SLACK_CHANGED: RunOptions = {
  refresh: false,
  deliver: false,
  revalidate: [["/admin/integrations"], ["/projects", "layout"]],
};

export async function loadSlackSettings(): Promise<SlackSettings> {
  return slackQueries.loadSlackSettings(await actionContext());
}

export async function connectSlack(token: string): Promise<ActionResult & { channels?: number }> {
  const clean = typeof token === "string" ? token.trim() : "";
  const problem = slackTokenProblem(clean);
  if (problem) return { error: problem };
  let identity: SlackIdentity;
  let channels: SlackChannelInput[];
  try {
    identity = await slackAuthTest(clean);
    channels = await slackListChannels(clean);
  } catch (error) {
    return { error: slackErrorMessage(error) };
  }
  return runWith((ctx) => slackApi.connectSlack(ctx, { token: clean, identity, channels }), SLACK_CHANGED);
}

export async function refreshSlackChannels(): Promise<ActionResult & { channels?: number }> {
  return runWith(async (ctx) => {
    await slackQueries.requireSlackAdmin(ctx);
    // The service role, for this one read only, after the database said the caller is a workspace admin.
    const admin = adminContext();
    if (!admin) throw new ApiError("failed", "Refreshing channels needs the server's service key. Connect Slack again instead.");
    const botToken = await slackQueries.getSlackBotToken(admin);
    let channels: SlackChannelInput[];
    let scopes: string[] | null = null;
    try {
      // Dec 3 batch 47: auth.test's x-oauth-scopes tell the setup checklist which scopes the app has.
      scopes = (await slackAuthTest(botToken)).scopes;
      channels = await slackListChannels(botToken);
    } catch (error) {
      throw new ApiError("failed", slackErrorMessage(error));
    }
    return slackApi.syncSlackChannels(ctx, channels, scopes);
  }, SLACK_CHANGED);
}

export async function disconnectSlack(): Promise<ActionResult> {
  return run((ctx) => slackApi.disconnectSlack(ctx), SLACK_CHANGED);
}

export async function addSlackWebhookDestination(name: string, url: string): Promise<ActionResult> {
  return run((ctx) => slackApi.addSlackWebhookDestination(ctx, name, url), SLACK_CHANGED);
}

export async function renameSlackDestination(destinationId: string, name: string): Promise<ActionResult> {
  return run((ctx) => slackApi.renameSlackDestination(ctx, destinationId, name), SLACK_CHANGED);
}

export async function removeSlackDestination(destinationId: string): Promise<ActionResult> {
  return run((ctx) => slackApi.removeSlackDestination(ctx, destinationId), SLACK_CHANGED);
}

// A project's Slack channel (Settings → Integrations; project Admins and Owners).
export async function setProjectSlackDestination(projectId: string, destinationId: string | null): Promise<ActionResult> {
  return run((ctx) => slackApi.setProjectSlackDestination(ctx, projectId, destinationId), {
    refresh: false,
    deliver: false,
    revalidate: [[`/projects/${projectId}/settings/integrations`]],
  });
}

// ---------------------------------------------------------------------------------------------------------
// Dec 3 batch 47 (note 15): anyone links their own Slack account (Settings → Notifications), once a
// workspace admin connected the workspace's Slack app. The app finds them in Slack by email with the bot
// token (users.lookupByEmail: their sign-in email first, else one they type), DMs them a 6-number code, and
// links them when they type it back. The bot token and the begin step are the service role's, and only
// after the person's own context said they may link; the code never leaves this function except in the DM
// (the database keeps its hash). Nothing here logs the code or an email address.

const LINK_OPTIONS: RunOptions = { refresh: false, deliver: false, revalidate: [["/admin/integrations"]] };

export async function startSlackLink(email?: string | null): Promise<ActionResult & SlackLinkStart> {
  const typed = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (typed) {
    const problem = slackEmailProblem(typed);
    if (problem) return { error: problem };
  }
  return runWith(async (ctx): Promise<SlackLinkStart> => {
    const user = await getSignedInUser(ctx);
    if (!user) throw new ApiError("unauthenticated", "Sign in first");
    if (!(await slackQueries.slackLinkAllowed(ctx))) {
      throw new ApiError("forbidden", "Slack isn’t connected for this workspace yet. Ask a workspace admin to connect it.");
    }
    const admin = adminContext();
    if (!admin) throw new ApiError("failed", "Linking Slack needs the server's service key. Ask whoever runs the app.");
    const token = await slackQueries.getSlackBotToken(admin);
    const ownEmail = user.email?.toLowerCase() || "";
    const lookupEmail = typed || ownEmail;
    if (!lookupEmail) return { needsEmail: true, triedEmail: null };
    // Every look-up is counted before Slack is asked (10 an hour per person), so nobody can test which
    // addresses have a Slack account at will, or use up the workspace's look-up limit.
    await slackApi.noteSlackLinkLookup(admin, user.id);

    let member;
    try {
      member = await slackLookupByEmail(token, lookupEmail);
      if (member && !member.teamId) member = { ...member, teamId: (await slackAuthTest(token)).teamId };
    } catch (error) {
      throw new ApiError("failed", slackErrorMessage(error));
    }
    if (!member) {
      if (!typed) return { needsEmail: true, triedEmail: lookupEmail };
      throw new ApiError("not_found", "No one in the workspace’s Slack uses that email. Check the email on your Slack profile.");
    }
    if (member.deleted) throw new ApiError("invalid", "That Slack account is deactivated.");
    if (member.isBot) throw new ApiError("invalid", "That Slack account is a bot.");
    if (!member.teamId) throw new ApiError("failed", "Slack didn’t say which workspace that account is in. Try again.");

    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const requestId = await slackApi.beginSlackLink(admin, {
      profileId: user.id,
      member: { slackUserId: member.id, slackTeamId: member.teamId, displayName: member.name, email: lookupEmail },
      code,
    });
    try {
      await slackPostMessage(token, { channel: member.id, text: slackLinkCodeMessage(code) });
    } catch (error) {
      await slackApi.cancelSlackLinkRequest(admin, requestId).catch(() => undefined);
      throw new ApiError("failed", slackErrorMessage(error));
    }
    // A typed address that isn't the person's own sign-in email gets no Slack name back until the code is
    // confirmed: the name would tell them whose account that address is.
    return { sentTo: typed && typed !== ownEmail ? null : member.name };
  }, LINK_OPTIONS);
}

export async function confirmSlackLink(code: string): Promise<ActionResult & Partial<SlackLinkConfirmation>> {
  return runWith((ctx) => slackApi.confirmSlackLink(ctx, code), LINK_OPTIONS);
}

export async function unlinkSlack(): Promise<ActionResult & { unlinked?: boolean }> {
  return runWith((ctx) => slackApi.unlinkSlack(ctx), LINK_OPTIONS);
}
