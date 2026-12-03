// Dec 3 batch 47 (S4): the notifications area's writes — turning a task, a project, or a kind of notification off
// and back on (the Inbox card's "…" menu, Settings → Notifications, an email's mute link). Every function takes
// the caller's ApiContext first, validates its own input, writes only through ctx.db (the person's own rows:
// RLS, the mute guard, and the link's own checks), and throws ApiError on any refusal; no Next.js here.
import { getMySettings } from "../me/queries";
import type { ApiContext } from "../core/context";
import { check, rpcMissing } from "../core/db";
import { ApiError, NEEDS_DATABASE_UPDATE, invalid } from "../core/errors";
import { id } from "../core/validate";
import { type KindSwitches, type MuteInput, type MuteResult, muteResultFrom } from "./model";
import { isMuteScope, isMuteSource, MUTE_LINK_PATTERN, type MuteScope } from "../../notification-mutes";
import { isNotificationKind, type NotificationChannel, type NotificationKind } from "../../notifications";

const COULDNT_SAVE = "Couldn’t change your notifications";

export async function muteNotifications(ctx: ApiContext, input: MuteInput): Promise<MuteResult> {
  if (!input || !isMuteScope(input.scope)) throw invalid("Turn off a task or a project");
  const source = input.source ?? "settings";
  if (!isMuteSource(source)) throw invalid("Unknown source");
  const taskId = input.scope === "task" ? id(input.taskId, "task") : null;
  const projectId = input.scope === "project" ? id(input.projectId, "project") : null;
  const result = await ctx.db.rpc("mute_notifications", {
    mute_scope: input.scope,
    target_task: taskId,
    target_project: projectId,
    mute_source: source,
  });
  if (rpcMissing(result.error)) throw new ApiError("not_deployed", NEEDS_DATABASE_UPDATE);
  check(result, COULDNT_SAVE);
  const mute = muteResultFrom(result.data);
  if (!mute) throw new ApiError("failed", COULDNT_SAVE);
  return mute;
}

export async function unmuteNotifications(ctx: ApiContext, muteId: string): Promise<void> {
  const result = await ctx.db.rpc("unmute_notifications", { target_mute: id(muteId, "mute") });
  if (rpcMissing(result.error)) throw new ApiError("not_deployed", NEEDS_DATABASE_UPDATE);
  check(result, COULDNT_SAVE);
}

// The confirm page's button. A link that can't be used says why (expired, someone else's, no longer open).
export async function useNotificationMuteLink(ctx: ApiContext, token: string, scope: MuteScope): Promise<MuteResult> {
  if (typeof token !== "string" || !MUTE_LINK_PATTERN.test(token)) throw invalid("This link doesn’t work");
  if (!isMuteScope(scope)) throw invalid("Turn off a task or a project");
  const result = await ctx.db.rpc("use_notification_mute_link", { link_token: token, mute_scope: scope });
  if (rpcMissing(result.error)) throw new ApiError("not_deployed", NEEDS_DATABASE_UPDATE);
  check(result, COULDNT_SAVE);
  const answer = result.data as { status?: string } | null;
  switch (answer?.status) {
    case "muted": {
      const mute = muteResultFrom(result.data);
      if (mute) return mute;
      break;
    }
    case "expired":
      throw invalid("This link expired. Turn it off from Notification settings instead.");
    case "other_person":
      throw new ApiError("forbidden", "This link is for someone else’s email");
    case "no_access":
      throw new ApiError("not_found", "You can’t open this any more, so there’s nothing to turn off");
  }
  throw invalid("This link doesn’t work");
}

async function setSwitch(ctx: ApiContext, kind: NotificationKind, channel: NotificationChannel, enabled: boolean) {
  const result = await ctx.db.rpc("set_notification_setting", { category: kind, channel, enabled });
  if (rpcMissing(result.error)) throw new ApiError("not_deployed", NEEDS_DATABASE_UPDATE);
  check(result, COULDNT_SAVE);
}

// "Turn off this type" from an Inbox card: the kind's Inbox, Email, and Slack switches go off. Returns what they
// were, for Undo. Turning off comment emails first pins mention emails (they follow that switch until set), as
// Settings → Notifications does.
export async function turnOffNotificationKind(ctx: ApiContext, kind: string): Promise<KindSwitches> {
  if (!isNotificationKind(kind)) throw invalid("Unknown notification kind");
  const settings = (await getMySettings(ctx, undefined))?.notifications;
  if (!settings) throw new ApiError("not_deployed", NEEDS_DATABASE_UPDATE);
  const before = settings[kind];
  if (kind === "comment" && before.email) await setSwitch(ctx, "mention", "email", settings.mention.email);
  if (before.inbox) await setSwitch(ctx, kind, "inbox", false);
  if (before.email) await setSwitch(ctx, kind, "email", false);
  if (before.slack) await setSwitch(ctx, kind, "slack", false);
  return { kind, inbox: before.inbox, email: before.email, slack: before.slack };
}

// Undo: put the kind's switches back to what they were.
export async function restoreNotificationKind(ctx: ApiContext, previous: KindSwitches): Promise<void> {
  if (!previous || !isNotificationKind(previous.kind)) throw invalid("Unknown notification kind");
  const kind = previous.kind;
  if (previous.inbox) await setSwitch(ctx, kind, "inbox", true);
  if (previous.email) await setSwitch(ctx, kind, "email", true);
  if (previous.slack) await setSwitch(ctx, kind, "slack", true);
}
