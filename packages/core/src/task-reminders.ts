// Dec 3 batch 47 (Avi's note 14): task reminders. Mirrors 20261203100000_dec3_b47_reminders_a.sql:
// task_reminders (offset_minutes 0..43200, at most 8 a task), task_reminder_fire_at() (a timed due date minus the
// offset; a date-only one counts back from 9:00 AM in the recipient's zone), and set_task_reminders().
// Browser + server.

import { zonedInstant } from "./calendar-events";

export type TaskReminder = { id: string; offsetMinutes: number; notifyFollowers: boolean };
export type TaskReminderInput = { offsetMinutes: number; notifyFollowers: boolean };

export const MAX_REMINDERS = 8;
export const MAX_REMINDER_OFFSET = 43_200; // 30 days
// A date-only due date reminds as if it were due at this time in each person's own zone.
export const DATE_ONLY_REMINDER_TIME = "09:00";

export const REMINDER_PRESETS = [
  { key: "at_due", minutes: 0, label: "At due time" },
  { key: "15m", minutes: 15, label: "15 minutes before" },
  { key: "1h", minutes: 60, label: "1 hour before" },
  { key: "1d", minutes: 1440, label: "1 day before" },
  { key: "2d", minutes: 2880, label: "2 days before" },
] as const;

export type ReminderUnit = "minutes" | "hours" | "days";
export const REMINDER_UNITS: readonly { value: ReminderUnit; label: string; minutes: number }[] = [
  { value: "minutes", label: "minutes", minutes: 1 },
  { value: "hours", label: "hours", minutes: 60 },
  { value: "days", label: "days", minutes: 1440 },
];

export const isPresetReminder = (minutes: number): boolean => REMINDER_PRESETS.some((p) => p.minutes === minutes);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// "At due time", "15 minutes before", "3 hours before", "4 days before", "1 day 2 hours before".
export function reminderLabel(minutes: number): string {
  if (minutes <= 0) return "At due time";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  const parts: string[] = [];
  if (days) parts.push(plural(days, "day"));
  if (hours) parts.push(plural(hours, "hour"));
  if (mins) parts.push(plural(mins, "minute"));
  return `${parts.join(" ")} before`;
}

// The short summary next to "Reminders": "1 hour before, 1 day before" / "None".
export function remindersSummary(list: readonly { offsetMinutes: number }[]): string {
  if (!list.length) return "None";
  return [...list]
    .sort((a, b) => a.offsetMinutes - b.offsetMinutes)
    .map((r) => reminderLabel(r.offsetMinutes))
    .join(", ");
}

// A custom reminder's minutes, or null when it doesn't fit (whole numbers, 0..30 days).
export function customToMinutes(amount: number, unit: ReminderUnit): number | null {
  if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount < 0) return null;
  const per = REMINDER_UNITS.find((u) => u.value === unit)?.minutes ?? 0;
  if (!per) return null;
  const minutes = amount * per;
  return minutes <= MAX_REMINDER_OFFSET ? minutes : null;
}

// What's wrong with a list before it's sent (set_task_reminders refuses the same), or null.
export function remindersProblem(list: readonly TaskReminderInput[]): string | null {
  if (list.length > MAX_REMINDERS) return `A task can have at most ${MAX_REMINDERS} reminders.`;
  for (const r of list) {
    if (!Number.isInteger(r.offsetMinutes) || r.offsetMinutes < 0 || r.offsetMinutes > MAX_REMINDER_OFFSET) {
      return "Each reminder needs whole minutes before the due time (up to 30 days).";
    }
  }
  if (new Set(list.map((r) => r.offsetMinutes)).size !== list.length) return "That reminder is already set.";
  return null;
}

// Adds or removes one offset, keeping the list sorted (the followers switch applies to every reminder).
export function toggleReminder(list: readonly TaskReminderInput[], minutes: number, notifyFollowers: boolean): TaskReminderInput[] {
  const has = list.some((r) => r.offsetMinutes === minutes);
  const next = has
    ? list.filter((r) => r.offsetMinutes !== minutes)
    : [...list, { offsetMinutes: minutes, notifyFollowers }];
  return next.sort((a, b) => a.offsetMinutes - b.offsetMinutes);
}

// One change to a task's reminders (review F13): the editor sends changes, not whole lists, and the server applies
// each to the list as it is now, so a reminder added in another tab (or by a save still on its way) is never lost.
export type ReminderChange =
  | { kind: "add"; offsetMinutes: number; notifyFollowers: boolean }
  | { kind: "remove"; offsetMinutes: number }
  | { kind: "followers"; notifyFollowers: boolean };

export function applyReminderChange(list: readonly TaskReminderInput[], change: ReminderChange): TaskReminderInput[] {
  const current = list.map((r) => ({ offsetMinutes: r.offsetMinutes, notifyFollowers: r.notifyFollowers }));
  const next =
    change.kind === "add"
      ? current.some((r) => r.offsetMinutes === change.offsetMinutes)
        ? current
        : [...current, { offsetMinutes: change.offsetMinutes, notifyFollowers: change.notifyFollowers }]
      : change.kind === "remove"
        ? current.filter((r) => r.offsetMinutes !== change.offsetMinutes)
        : current.map((r) => ({ ...r, notifyFollowers: change.notifyFollowers }));
  return next.sort((a, b) => a.offsetMinutes - b.offsetMinutes);
}

export function isReminderChange(value: unknown): value is ReminderChange {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (v.kind === "followers") return typeof v.notifyFollowers === "boolean";
  if (typeof v.offsetMinutes !== "number" || !Number.isInteger(v.offsetMinutes)) return false;
  if (v.kind === "remove") return true;
  return v.kind === "add" && typeof v.notifyFollowers === "boolean";
}

// When a reminder fires (an ISO instant), or null without a due date. Mirrors task_reminder_fire_at().
export function reminderFireAt(
  due: { dueOn: string | null; dueAt: string | null },
  offsetMinutes: number,
  zone: string,
): string | null {
  const offsetMs = offsetMinutes * 60_000;
  if (due.dueAt) {
    const at = Date.parse(due.dueAt);
    return Number.isNaN(at) ? null : new Date(at - offsetMs).toISOString();
  }
  if (!due.dueOn) return null;
  // Date-only: count back on the local calendar and wall clock (whole days, then the rest), so "1 day before"
  // is 9:00 AM the day before even across a clock change (review F11; task_reminder_fire_at does the same).
  const [y, m, d] = due.dueOn.split("-").map(Number);
  const [h, mi] = DATE_ONLY_REMINDER_TIME.split(":").map(Number);
  if (![y, m, d].every(Number.isFinite)) return null;
  const local = new Date(Date.UTC(y, m - 1, d - Math.floor(offsetMinutes / 1440), h, mi - (offsetMinutes % 1440)));
  const day = local.toISOString().slice(0, 10);
  const hhmm = local.toISOString().slice(11, 16);
  try {
    return zonedInstant(day, hhmm, zone);
  } catch {
    return zonedInstant(day, hhmm, "UTC");
  }
}

// task_pane_rows' "reminders" (or set_task_reminders' answer) → TaskReminder[].
export function parseReminders(value: unknown): TaskReminder[] {
  if (!Array.isArray(value)) return [];
  const out: TaskReminder[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.offset_minutes !== "number") continue;
    out.push({ id: r.id, offsetMinutes: r.offset_minutes, notifyFollowers: r.notify_followers === true });
  }
  return out.sort((a, b) => a.offsetMinutes - b.offsetMinutes);
}

// The Inbox / email line for a reminder item: "Reminder: due today at 3:00 PM" style text from its data.
export function reminderDueText(
  data: { due_on?: unknown; due_at?: unknown; time_zone?: unknown },
  todayIso?: string,
): string {
  const zone = typeof data.time_zone === "string" && data.time_zone ? data.time_zone : "UTC";
  const safe = (fn: (z: string) => string) => {
    try {
      return fn(zone);
    } catch {
      return fn("UTC");
    }
  };
  if (typeof data.due_at === "string" && data.due_at) {
    const at = new Date(data.due_at);
    return safe((z) => {
      const day = at.toLocaleDateString("en-US", { timeZone: z, weekday: "short", month: "short", day: "numeric" });
      const time = at.toLocaleTimeString("en-US", { timeZone: z, hour: "numeric", minute: "2-digit" });
      const localDay = at.toLocaleDateString("en-CA", { timeZone: z });
      return todayIso && localDay === todayIso ? `Due today at ${time}` : `Due ${day} at ${time}`;
    });
  }
  if (typeof data.due_on === "string" && data.due_on) {
    if (todayIso && data.due_on === todayIso) return "Due today";
    const [y, m, d] = data.due_on.split("-").map(Number);
    const day = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
      timeZone: "UTC",
      weekday: "short",
      month: "short",
      day: "numeric",
    });
    return `Due ${day}`;
  }
  return "Due soon";
}
