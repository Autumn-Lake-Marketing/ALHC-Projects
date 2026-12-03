// Dec 3 batch 47, slice S9 — note 14 (task reminders): the fire-time math (same vectors as suite zz68), labels,
// custom amounts, the list rules, and the notification kind.
import assert from "node:assert/strict";
import { test } from "node:test";
import { INBOX_CATEGORIES, inboxCategory, isTaskReminder } from "../src/inbox";
import { NOTIFICATION_KINDS, isNotificationKind, notificationKindOf, resolveNotificationSettings } from "../src/notifications";
import {
  MAX_REMINDERS,
  customToMinutes,
  parseReminders,
  reminderDueText,
  reminderFireAt,
  reminderLabel,
  remindersProblem,
  remindersSummary,
  toggleReminder,
  applyReminderChange,
  isReminderChange,
} from "../src/task-reminders";
import { changeTaskReminders, setTaskReminders } from "../src/api/tasks/mutations";
import type { ApiContext } from "../src/api/core/context";

test("timed due dates: the due time minus the offset", () => {
  assert.equal(reminderFireAt({ dueOn: null, dueAt: "2026-12-10T20:00:00Z" }, 60, "Asia/Jerusalem"), "2026-12-10T19:00:00.000Z");
  assert.equal(reminderFireAt({ dueOn: "2026-12-10", dueAt: "2026-12-10T20:00:00Z" }, 0, "UTC"), "2026-12-10T20:00:00.000Z");
});

test("date-only due dates count back from 9:00 AM in the person's zone", () => {
  assert.equal(reminderFireAt({ dueOn: "2026-12-10", dueAt: null }, 0, "Asia/Jerusalem"), "2026-12-10T07:00:00.000Z");
  assert.equal(reminderFireAt({ dueOn: "2026-12-10", dueAt: null }, 1440, "Asia/Jerusalem"), "2026-12-09T07:00:00.000Z");
  assert.equal(reminderFireAt({ dueOn: "2026-12-10", dueAt: null }, 15, "America/New_York"), "2026-12-10T13:45:00.000Z");
  // Summer time in New York (UTC−4).
  assert.equal(reminderFireAt({ dueOn: "2026-07-01", dueAt: null }, 0, "America/New_York"), "2026-07-01T13:00:00.000Z");
  assert.equal(reminderFireAt({ dueOn: "2026-12-10", dueAt: null }, 0, "Not/AZone"), "2026-12-10T09:00:00.000Z");
  assert.equal(reminderFireAt({ dueOn: null, dueAt: null }, 0, "UTC"), null);
  // Review F11: date-only reminders stay at 9:00 local across a clock change (same vectors as zz68).
  assert.equal(reminderFireAt({ dueOn: "2026-03-09", dueAt: null }, 1440, "America/New_York"), "2026-03-08T13:00:00.000Z");
  assert.equal(reminderFireAt({ dueOn: "2026-03-09", dueAt: null }, 2880, "America/New_York"), "2026-03-07T14:00:00.000Z");
  assert.equal(reminderFireAt({ dueOn: "2026-11-02", dueAt: null }, 1440, "America/New_York"), "2026-11-01T14:00:00.000Z");
  assert.equal(reminderFireAt({ dueOn: "2026-03-09", dueAt: null }, 1500, "America/New_York"), "2026-03-08T12:00:00.000Z");
});

test("labels and the summary", () => {
  assert.equal(reminderLabel(0), "At due time");
  assert.equal(reminderLabel(15), "15 minutes before");
  assert.equal(reminderLabel(60), "1 hour before");
  assert.equal(reminderLabel(180), "3 hours before");
  assert.equal(reminderLabel(2880), "2 days before");
  assert.equal(reminderLabel(1500), "1 day 1 hour before");
  assert.equal(remindersSummary([]), "None");
  assert.equal(remindersSummary([{ offsetMinutes: 1440 }, { offsetMinutes: 60 }]), "1 hour before, 1 day before");
});

test("custom amounts: whole numbers, up to 30 days", () => {
  assert.equal(customToMinutes(3, "hours"), 180);
  assert.equal(customToMinutes(30, "days"), 43_200);
  assert.equal(customToMinutes(31, "days"), null);
  assert.equal(customToMinutes(1.5, "hours"), null);
  assert.equal(customToMinutes(-1, "minutes"), null);
});

test("the list: toggling, limits, duplicates", () => {
  const one = toggleReminder([], 60, false);
  assert.deepEqual(one, [{ offsetMinutes: 60, notifyFollowers: false }]);
  assert.deepEqual(toggleReminder(toggleReminder(one, 0, false), 60, false), [{ offsetMinutes: 0, notifyFollowers: false }]);
  assert.equal(remindersProblem(one), null);
  const many = Array.from({ length: MAX_REMINDERS + 1 }, (_, i) => ({ offsetMinutes: i, notifyFollowers: false }));
  assert.match(remindersProblem(many) ?? "", /at most/);
  assert.match(remindersProblem([{ offsetMinutes: 1.5, notifyFollowers: false }]) ?? "", /whole minutes/);
  assert.match(remindersProblem([{ offsetMinutes: 60, notifyFollowers: false }, { offsetMinutes: 60, notifyFollowers: true }]) ?? "", /already/);
});

test("parseReminders reads the pane's rows, sorted", () => {
  assert.deepEqual(
    parseReminders([
      { id: "b", offset_minutes: 1440, notify_followers: true },
      { id: "a", offset_minutes: 60 },
      { nope: 1 },
    ]),
    [
      { id: "a", offsetMinutes: 60, notifyFollowers: false },
      { id: "b", offsetMinutes: 1440, notifyFollowers: true },
    ],
  );
  assert.deepEqual(parseReminders(null), []);
});

test("reminder items are their own kind (Inbox on, email off by default)", () => {
  assert.ok(isNotificationKind("reminder"));
  assert.ok(NOTIFICATION_KINDS.some((k) => k.key === "reminder" && k.label === "Reminders"));
  const item = { kind: "rule", data: { task_reminder: true } };
  assert.equal(notificationKindOf(item), "reminder");
  assert.equal(inboxCategory(item), "reminder");
  assert.ok(isTaskReminder(item));
  assert.ok(INBOX_CATEGORIES.some((c) => c.key === "reminder"));
  assert.equal(notificationKindOf({ kind: "rule", data: { field_change: true } }), "field_change");
  assert.equal(notificationKindOf({ kind: "rule", data: {} }), "rule");
  const settings = resolveNotificationSettings([], true);
  assert.deepEqual(settings.reminder, { inbox: true, email: false, slack: true }); // Slack on by default for reminders (S10: only linked people get DMs)
  const chosen = resolveNotificationSettings([], true, [{ kind: "reminder", channel: "email", enabled: true }]);
  assert.equal(chosen.reminder.email, true);
});

test("the Inbox / email line says when it's due", () => {
  assert.equal(reminderDueText({ due_on: "2026-12-10" }), "Due Thu, Dec 10");
  assert.equal(reminderDueText({ due_on: "2026-12-10" }, "2026-12-10"), "Due today");
  assert.equal(reminderDueText({ due_at: "2026-12-10T20:00:00Z", time_zone: "America/New_York" }), "Due Thu, Dec 10 at 3:00 PM");
  assert.equal(
    reminderDueText({ due_at: "2026-12-10T20:00:00Z", time_zone: "America/New_York" }, "2026-12-10"),
    "Due today at 3:00 PM",
  );
  assert.equal(reminderDueText({}), "Due soon");
});

test("setTaskReminders refuses bad lists before the database", async () => {
  const ctx = { db: { rpc: () => assert.fail("no call") } } as unknown as ApiContext;
  await assert.rejects(
    setTaskReminders(ctx, "00000000-0000-4000-8000-000000000001", Array.from({ length: 9 }, (_, i) => ({ offsetMinutes: i, notifyFollowers: false }))),
    /at most/,
  );
  await assert.rejects(
    setTaskReminders(ctx, "00000000-0000-4000-8000-000000000001", [{ offsetMinutes: 50_000, notifyFollowers: false }]),
    /whole minutes/,
  );
});

test("review F13: one change is applied to the list as it is now, so nothing added meanwhile is lost", () => {
  // The browser saw [1 hour]; meanwhile another tab added 1 day. Adding 3 hours keeps both.
  const now = [
    { offsetMinutes: 60, notifyFollowers: false },
    { offsetMinutes: 1440, notifyFollowers: false },
  ];
  assert.deepEqual(applyReminderChange(now, { kind: "add", offsetMinutes: 180, notifyFollowers: true }).map((r) => r.offsetMinutes), [60, 180, 1440]);
  assert.deepEqual(applyReminderChange(now, { kind: "add", offsetMinutes: 60, notifyFollowers: true }), now, "adding twice is a no-op");
  assert.deepEqual(applyReminderChange(now, { kind: "remove", offsetMinutes: 60 }).map((r) => r.offsetMinutes), [1440]);
  assert.ok(applyReminderChange(now, { kind: "followers", notifyFollowers: true }).every((r) => r.notifyFollowers));
  assert.ok(isReminderChange({ kind: "remove", offsetMinutes: 60 }));
  assert.ok(!isReminderChange({ kind: "add", offsetMinutes: 60 }), "add needs the followers flag");
  assert.ok(!isReminderChange({ kind: "set", list: [] }));
});

test("review F13: changeTaskReminders sends one change to change_task_reminder (no read-then-replace)", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  let reads = 0;
  const ctx = {
    db: {
      from: () => {
        reads += 1;
        throw new Error("no client-side read of the list");
      },
      rpc: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        return { data: [{ id: "r1", offset_minutes: 60, notify_followers: false }], error: null };
      },
    },
    memo: null,
  } as unknown as ApiContext;
  const task = "0f1e2d3c-4b5a-4968-8776-655443322110";
  const out = await changeTaskReminders(ctx, task, { kind: "add", offsetMinutes: 60, notifyFollowers: false });
  await changeTaskReminders(ctx, task, { kind: "remove", offsetMinutes: 1440 });
  await changeTaskReminders(ctx, task, { kind: "followers", notifyFollowers: true });
  assert.equal(reads, 0);
  assert.deepEqual(calls, [
    { name: "change_task_reminder", args: { target_task: task, change_op: "add", change_offset: 60, change_followers: false } },
    { name: "change_task_reminder", args: { target_task: task, change_op: "remove", change_offset: 1440 } },
    { name: "change_task_reminder", args: { target_task: task, change_op: "followers", change_followers: true } },
  ]);
  assert.equal(out[0].offsetMinutes, 60);
  await assert.rejects(
    changeTaskReminders(ctx, task, { kind: "add", offsetMinutes: 50_000, notifyFollowers: false }),
    /30 days/,
  );
});
