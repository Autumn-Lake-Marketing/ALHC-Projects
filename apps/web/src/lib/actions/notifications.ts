"use server";
// Dec 3 batch 47 (S4): turning notifications off and back on — the Inbox card's "…" menu, Settings →
// Notifications, and an email's mute link — thin wrappers around packages/core/src/api/notifications/mutations.ts.
import type { ActionResult } from "@alhc/core/api/core/result";
import type { KindSwitches, MuteInput, MuteResult } from "@alhc/core/api/notifications/model";
import * as notificationsApi from "@alhc/core/api/notifications/mutations";
import type { MuteScope } from "@alhc/core/notification-mutes";
import { run, runWith } from "@/lib/server/action";

// Muting stores a row and changes nothing on screen besides the toast and Settings' list, which the caller
// updates itself: no refresh, nothing to deliver.
const QUIET = { refresh: false, deliver: false } as const;

export async function muteNotifications(input: MuteInput): Promise<ActionResult & Partial<MuteResult>> {
  return runWith((ctx) => notificationsApi.muteNotifications(ctx, input), QUIET);
}

export async function unmuteNotifications(muteId: string): Promise<ActionResult> {
  return run((ctx) => notificationsApi.unmuteNotifications(ctx, muteId), QUIET);
}

// The switches before the change come back for Undo.
export async function turnOffNotificationKind(kind: string): Promise<ActionResult & { previous?: KindSwitches }> {
  return runWith(async (ctx) => ({ previous: await notificationsApi.turnOffNotificationKind(ctx, kind) }), QUIET);
}

export async function restoreNotificationKind(previous: KindSwitches): Promise<ActionResult> {
  return run((ctx) => notificationsApi.restoreNotificationKind(ctx, previous), QUIET);
}

// The /notifications/mute page's button (signed in; the token alone never acts).
export async function muteFromLink(token: string, scope: MuteScope): Promise<ActionResult & Partial<MuteResult>> {
  const apply = notificationsApi.useNotificationMuteLink;
  return runWith((ctx) => apply(ctx, token, scope), QUIET);
}
