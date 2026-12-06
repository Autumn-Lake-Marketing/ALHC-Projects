// Notification kinds and their Inbox / Email (/ Slack) switches (Real features 2), mirrored from
// 20261013020000_real_2.sql: notification_settings.kind, notification_category(), and the defaults in
// notification_wanted(). Dec 3 batch 47 added the kind approval_request ("Someone asks you to approve") and the
// Slack channel, both stored in notification_preferences (20261203040000_dec3_b47_notifications_a.sql).
// Browser + server.

import type { Json } from "./supabase/database.types";

export const NOTIFICATION_KINDS = [
  {
    key: "assigned",
    label: "Task assignments",
    description: "Someone assigns a task to you.",
  },
  {
    key: "mention",
    label: "@mentions",
    description: "Someone @mentions you in a comment or a project message.",
  },
  {
    key: "comment",
    label: "Comments on tasks you follow",
    description: "A new comment on a task you follow (you follow tasks you create, are assigned, or comment on).",
  },
  {
    key: "message",
    label: "Messages",
    description: "A reply in a project message thread you started or took part in.",
  },
  {
    key: "status_update",
    label: "Status updates",
    description: "A new status update on a project you're a member of.",
  },
  {
    key: "approval_request",
    label: "Someone asks you to approve",
    description: "You’re made an approver of a task, it’s sent to you for approval, or an approval you owe is due.",
  },
  {
    key: "approval",
    label: "Approval decisions",
    description: "An approval on a task you follow is decided.",
  },
  {
    key: "completed",
    label: "Completed tasks",
    description: "A task you follow is marked complete.",
  },
  {
    key: "reminder",
    label: "Reminders",
    description: "A reminder set on a task assigned to you (or on a task you follow, when it asks) comes due.",
  },
  {
    key: "field_change",
    label: "Field changes",
    description: "A field set to “Notify followers when changed” changes on a task you follow.",
  },
  {
    key: "rule",
    label: "Automation notifications",
    description: "A project automation sends you a notification.",
  },
] as const;

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]["key"];
// Slack is only shown in Settings once a person has linked their Slack account.
export type NotificationChannel = "inbox" | "email" | "slack";
export const NOTIFICATION_CHANNELS = ["inbox", "email", "slack"] as const satisfies readonly NotificationChannel[];

export function isNotificationKind(value: unknown): value is NotificationKind {
  return NOTIFICATION_KINDS.some((k) => k.key === value);
}

export const isNotificationChannel = (value: unknown): value is NotificationChannel =>
  value === "inbox" || value === "email" || value === "slack";

export const notificationKindLabel = (kind: NotificationKind): string =>
  NOTIFICATION_KINDS.find((k) => k.key === kind)?.label ?? kind;

// One person's switches: an explicit choice per kind (null = the default) in the older table, and a switch per
// kind and channel in notification_preferences (it wins).
export type NotificationSettingRow = { kind: string; inbox: boolean | null; email: boolean | null };
export type NotificationPreferenceRow = { kind: string; channel: string; enabled: boolean };
export type NotificationSettings = Record<NotificationKind, { inbox: boolean; email: boolean; slack: boolean }>;

// approval_request has no older row: it never reads the old Approvals switch (that one is about decisions), so it
// defaults on in the Inbox unless its own row was turned off (old Approvals choices were copied onto it once).
const legacyRowOf = (kind: NotificationKind, byKind: Map<string, NotificationSettingRow>) =>
  kind === "approval_request" ? undefined : byKind.get(kind);

// Mirrors notification_wanted(): a notification_preferences row first; then the older row; then the defaults,
// which keep what happened before Real features 2 — every Inbox kind on; comment emails are
// profiles.email_comments; mention emails follow that switch until set; every other email off; Slack (only
// for people who linked it, Dec 3 batch 47 S10) on for what a person acts on: SLACK_DEFAULT_ON.
export const SLACK_DEFAULT_ON: readonly string[] = ["assigned", "mention", "approval_request", "comment", "reminder"];

export function resolveNotificationSettings(
  rows: readonly NotificationSettingRow[],
  emailComments: boolean,
  preferences: readonly NotificationPreferenceRow[] = [],
): NotificationSettings {
  const byKind = new Map(rows.map((r) => [r.kind, r] as const));
  const preference = (kind: string, channel: NotificationChannel) =>
    preferences.find((p) => p.kind === kind && p.channel === channel)?.enabled;
  return Object.fromEntries(
    NOTIFICATION_KINDS.map(({ key }) => {
      const row = legacyRowOf(key, byKind);
      const email =
        key === "comment"
          ? emailComments
          : (preference(key, "email") ?? row?.email ?? (key === "mention" ? emailComments : false));
      return [
        key,
        {
          inbox: preference(key, "inbox") ?? row?.inbox ?? true,
          email,
          slack: preference(key, "slack") ?? SLACK_DEFAULT_ON.includes(key),
        },
      ];
    }),
  ) as NotificationSettings;
}

// The kind an inbox item counts as (notification_category()): approval requests (and reminders, and "made
// you an approver") are "approval_request", decisions "approval"; a rule item with data.field_change is
// "field_change"; one with data.task_reminder (Dec 3 batch 47) is "reminder".
export function notificationKindOf(item: { kind: string; data: Json }): NotificationKind {
  switch (item.kind) {
    case "assigned":
    case "mention":
    case "comment":
    case "completed":
    case "message":
    case "status_update":
      return item.kind;
    case "approval_requested":
      return "approval_request";
    case "approval_decided":
      return "approval";
    default: {
      const d = item.data;
      const obj = !!d && typeof d === "object" && !Array.isArray(d) ? d : null;
      if (obj?.task_reminder === true) return "reminder";
      return obj?.field_change === true ? "field_change" : "rule";
    }
  }
}

// Dec 3 batch 47 (note 3): the Inbox item an approver gets when they're made an approver (no round yet).
export function isApproverAdded(item: { kind: string; data: Json }): boolean {
  const d = item.data;
  return (
    item.kind === "approval_requested" && !!d && typeof d === "object" && !Array.isArray(d) && d.event === "approver_added"
  );
}
