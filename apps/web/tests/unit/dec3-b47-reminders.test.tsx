// Dec 3 batch 47, slice S9 — note 14 (task reminders): the picker in the due date popover, the Inbox card's
// wording, and the reminder email.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { describeInboxItem } from "@/components/inbox/inbox-card";
import { RemindersEditor } from "@/components/task/task-reminders";
import { savedZoneKey } from "@/components/shell/time-zone-cookie";
import { fitPanel } from "@/components/popover";
import { ShellProvider } from "@/components/shell/shell-context";
import { ToastProvider } from "@/components/toast";
import { renderEmail } from "@/lib/email";
import type { OutboxRow } from "@/lib/email-layout";
import { DEFAULT_SIDEBAR_PREFS } from "@/lib/sidebar-prefs";
import type { InboxItem } from "@alhc/core/api/inbox/model";

process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com";

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const member = { id: "me", email: "me@example.com", name: "Me", avatarUrl: null };
const TASK = "0f1e2d3c-4b5a-4968-8776-655443322110";

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/my-tasks">
        <SearchParamsContext.Provider value={new URLSearchParams() as never}>
          <ShellProvider member={member as never} isWorkspaceAdmin={false} workspace={{ name: "ALHC", logoUrl: null }} initialSidebar={DEFAULT_SIDEBAR_PREFS}>
            <ToastProvider>{node}</ToastProvider>
          </ShellProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
}

test("the picker: presets ticked, customs listed with a remove button, followers", () => {
  const html = render(
    <RemindersEditor
      task={{ id: TASK, dueOn: "2026-12-10", dueAt: null }}
      saved={[
        { offsetMinutes: 60, notifyFollowers: true },
        { offsetMinutes: 180, notifyFollowers: true },
      ]}
      canEdit
    />,
  );
  for (const label of ["At due time", "15 minutes before", "1 hour before", "1 day before", "2 days before"]) {
    assert.ok(html.includes(label), label);
  }
  assert.ok(html.includes('aria-label="Remove reminder 3 hours before"'), "custom with a labelled remove");
  assert.ok(html.includes("Also remind followers"));
  assert.ok(html.includes("9:00 AM"), "date-only hint");
  assert.equal((html.match(/checked=""/g) ?? []).length, 2, "1 hour before + followers");
});

test("the picker: no due date disables it; below Editor no custom row or remove", () => {
  const noDue = render(<RemindersEditor task={{ id: TASK, dueOn: null, dueAt: null }} saved={[]} canEdit />);
  assert.ok(noDue.includes("Set a due date to use reminders."));
  assert.ok(noDue.includes("<fieldset disabled"));
  const viewer = render(
    <RemindersEditor task={{ id: TASK, dueOn: "2026-12-10", dueAt: "2026-12-10T20:00:00Z" }} saved={[{ offsetMinutes: 180, notifyFollowers: false }]} canEdit={false} />,
  );
  assert.ok(!viewer.includes("Remove reminder"));
  assert.ok(!viewer.includes(">Add<"));
});

test("the due date picker shows Reminders under Repeats", () => {
  const src = fs.readFileSync(new URL("../../src/components/task/task-dates.tsx", import.meta.url), "utf8");
  assert.match(src, /<TaskRecurrence[^\n]*\/>\n\s*<TaskReminders task=\{task\} \/>/);
});

test("Inbox card and email say Reminder, never 'Someone notified you'", () => {
  const item = {
    id: "i1",
    kind: "rule",
    data: { task_reminder: true, due_on: "2026-12-10", offset_minutes: 1440, time_zone: "UTC" },
    actorId: null,
    readAt: null,
    archivedAt: null,
    bookmarkedAt: null,
    createdAt: "2026-12-09T09:00:00Z",
    taskId: TASK,
    taskTitle: "Spring flyer",
    parentTitle: null,
    commentBody: null,
    message: null,
    teamMessage: null,
    statusUpdate: null,
    project: null,
    approval: null,
    emailFrom: null,
  } as unknown as InboxItem;
  const described = describeInboxItem(item);
  assert.equal(described.verb, "Reminder:");
  assert.equal(described.detail, "Due Thu, Dec 10");

  const row = {
    id: "00000000-0000-4000-8000-0000000000e1",
    task_id: null,
    rule_id: null,
    to_email: "someone@example.net",
    template: "custom",
    subject: null,
    payload: {
      kind: "notification",
      item_kind: "rule",
      category: "reminder",
      title: "Spring flyer",
      path: `/my-tasks?task=${TASK}`,
      task_id: TASK,
      data: { task_reminder: true, due_at: "2026-12-10T20:00:00Z", time_zone: "America/New_York" },
    },
    status: "sending",
    attempts: 1,
    last_error: null,
    provider_message_id: null,
    send_after: "2026-12-03T00:00:00Z",
    sent_at: null,
    created_at: "2026-12-03T00:00:00Z",
    updated_at: "2026-12-03T00:00:00Z",
    deleted_at: null,
    to_profile_id: "00000000-0000-4000-8000-0000000000p1",
    comment_id: null,
    max_attempts: 5,
    delivery_status: null,
    delivery_event_at: null,
    delivery_detail: null,
  } as unknown as OutboxRow;
  const email = renderEmail(row);
  assert.equal(email.subject, "Reminder: “Spring flyer” · Due Thu, Dec 10 at 3:00 PM");
  assert.ok(!email.html.includes("notified you"));
});

test("review F13: the editor sends one change at a time, never a whole list it may hold stale", () => {
  const src = fs.readFileSync(new URL("../../src/components/task/task-reminders.tsx", import.meta.url), "utf8");
  assert.ok(src.includes("changeTaskReminders(task.id, change)"));
  assert.ok(!src.includes("setTaskReminders"), "no whole-list saves from the editor");
  assert.ok(!/key=\{JSON\.stringify\(saved\)\}/.test(src), "no remount that resets the custom amount");
});

test("review F12: the browser's zone is remembered per person, so a second account gets its own saved", () => {
  assert.notEqual(savedZoneKey("a"), savedZoneKey("b"));
  const src = fs.readFileSync(new URL("../../src/components/shell/time-zone-cookie.tsx", import.meta.url), "utf8");
  assert.ok(src.includes("useShellMemberId()"));
  assert.ok(!src.includes('"alhc.tz.saved"'), "no per-browser key");
});

test("screenshot: a popover whose content grows (Reminders opening) moves back into a 900 px window", () => {
  const anchor = { top: 480, bottom: 512, left: 100, right: 300, width: 200, height: 32 };
  // Placed below the button at 516; Reminders opened and it is now 520 px tall: its bottom (1036) is off screen.
  const grown = { top: 516, bottom: 1036, left: 100, right: 404, width: 304, height: 520 };
  const next = fitPanel({ top: 516, left: 100, placed: true }, grown, anchor, 1280, 900);
  assert.ok(next, "it is moved");
  assert.ok((next.top ?? 0) >= 8 && (next.top ?? 0) + 520 <= 892, "it is inside the window");
  assert.equal(fitPanel({ top: 516, left: 100 }, { ...grown, bottom: 800, height: 284 }, anchor, 1280, 900), null, "fits: unchanged");
  const src = fs.readFileSync(new URL("../../src/components/popover.tsx", import.meta.url), "utf8");
  assert.ok(src.includes("new ResizeObserver"), "re-measured when its content changes");
});

test("review: the cron route also runs the reminder tick (where pg_cron is missing), before the email drain", () => {
  const src = fs.readFileSync(new URL("../../src/app/api/cron/workflows/route.ts", import.meta.url), "utf8");
  const tick = src.indexOf("await reminderTick(ctx)");
  assert.ok(tick > 0, "calls alhc_reminder_tick");
  assert.ok(tick < src.indexOf("await drainOutbox("), "before the drain, so reminder emails go out in the same run");
  assert.ok(/reminders\.error\.code !== "PGRST202"/.test(src), "a database without the function is not an error");
  const core = fs.readFileSync(new URL("../../../../packages/core/src/api/system/mutations.ts", import.meta.url), "utf8");
  assert.ok(core.includes('ctx.db.rpc("alhc_reminder_tick")'));
});
