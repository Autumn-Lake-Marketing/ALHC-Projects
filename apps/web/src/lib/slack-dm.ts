import "server-only";

// Dec 3 batch 47 (S10, Avi's note 15): the Slack DM drain. Rows come from slack_dm_outbox, queued by the
// Inbox pipeline for people who linked their Slack (queue_notification_slack). claim_slack_dms checks each
// row again at send time (still linked, still wanted, not muted, can still open the task), then the DM is
// posted with chat.postMessage to the linked Slack member id with the workspace's bot token (read once per
// run, never stored on a row) and plain URL buttons: Open task, Mute this task, Mute this project
// (7-day signed links from create_notification_mute_link → /notifications/mute), Notification settings.
// Logs carry counts and Slack's error code only — never a token, a mute link, or who was written to.
import { getSlackBotToken } from "@alhc/core/api/slack/queries";
import {
  claimSlackDms,
  completeSlackDm,
  createNotificationMuteLink,
} from "@alhc/core/api/system/mutations";
import { muteLinkUrls } from "@alhc/core/notification-mutes";
import {
  parseSlackDmRow,
  slackDmFailure,
  slackDmLinks,
  slackDmMessage,
  slackDmTokenReadStop,
  type SlackDmStop,
  type SlackDmRow,
} from "@alhc/core/slack-notify";
import { backgroundOrigin } from "@/lib/origin";
import { SlackApiError, slackPostMessage } from "@/lib/slack-api";
import { adminContext } from "@/lib/server/context";

type Admin = NonNullable<ReturnType<typeof adminContext>>;

export type SlackDmCounts = { claimed: number; sent: number; mocked: number; failed: number; retrying: number };

const mocked = () => process.env.INTEGRATIONS_MOCK === "true";

async function muteLinks(ctx: Admin, origin: string, row: SlackDmRow) {
  const targets = { taskId: row.taskId, projectId: row.projectId };
  if (!targets.taskId && !targets.projectId) return null;
  const token = await createNotificationMuteLink(ctx, {
    profileId: row.profileId,
    taskId: row.taskId,
    projectId: row.projectId,
    category: row.category,
    channel: "slack",
    sourceEmail: null,
  }).catch(() => null);
  return token ? muteLinkUrls(origin, token, targets) : null;
}

export async function drainSlackDms(options: { max?: number } = {}): Promise<SlackDmCounts | { skipped: string }> {
  const ctx = adminContext();
  if (!ctx) return { skipped: "no service role key" };
  const { data, error } = await claimSlackDms(ctx, options.max ?? 25);
  if (error) {
    // A database without this release's functions has nothing to send.
    if (error.code === "PGRST202") return { skipped: "not deployed" };
    throw new Error(`Failed to claim Slack DMs: ${error.code ?? "error"}`);
  }
  const rows = (data ?? []).map(parseSlackDmRow).filter((r): r is SlackDmRow => r !== null);
  const counts: SlackDmCounts = { claimed: rows.length, sent: 0, mocked: 0, failed: 0, retrying: 0 };
  if (rows.length === 0) return counts;

  let token: string | null = null;
  // Set when this run can't post any more: every row it still holds gets that same outcome (a failed token
  // read is retried; Slack refusing the token or a scope is that answer, not "not connected").
  let stop: SlackDmStop | null = null;
  if (!mocked()) {
    try {
      token = await getSlackBotToken(ctx);
    } catch (error) {
      stop = slackDmTokenReadStop(error);
    }
  }
  const origin = backgroundOrigin() ?? "https://projects.autumnlakemarketing.com";

  for (const row of rows) {
    if (!row.slackUserId) {
      await completeSlackDm(ctx, row.id, "gone", { errorCode: "not_linked" });
      counts.failed += 1;
      continue;
    }
    if (mocked()) {
      console.info(`[slack-dm:mocked] id=${row.id}`);
      await completeSlackDm(ctx, row.id, "mocked");
      counts.mocked += 1;
      continue;
    }
    if (stop || !token) {
      const { outcome: kind, errorCode, neededScopes } = stop ?? { outcome: "error" as const, errorCode: "not_connected" };
      const outcome = await completeSlackDm(ctx, row.id, kind, { errorCode, neededScopes });
      if (outcome === "pending") counts.retrying += 1;
      else counts.failed += 1;
      continue;
    }
    const message = slackDmMessage(row.payload, slackDmLinks(origin, row.payload, await muteLinks(ctx, origin, row)));
    try {
      const posted = await slackPostMessage(token, {
        channel: row.slackUserId,
        text: message.text,
        blocks: message.blocks,
      });
      await completeSlackDm(ctx, row.id, "sent", { messageTs: posted.ts });
      counts.sent += 1;
    } catch (cause) {
      const code = cause instanceof SlackApiError ? cause.code : cause instanceof Error && cause.name === "TimeoutError" ? "timeout" : "network";
      const kind = slackDmFailure(code);
      const neededScopes = cause instanceof SlackApiError ? cause.needed : null;
      const outcome = await completeSlackDm(ctx, row.id, kind, { errorCode: code, neededScopes });
      if (outcome === "pending") counts.retrying += 1;
      else counts.failed += 1;
      console.warn(`[slack-dm] not sent id=${row.id} code=${code}`);
      // A revoked token or a missing scope fails every other DM of this run the same way (with that answer).
      if (kind === "auth" || kind === "scope") stop = { outcome: kind, errorCode: code, neededScopes };
    }
  }
  return counts;
}
