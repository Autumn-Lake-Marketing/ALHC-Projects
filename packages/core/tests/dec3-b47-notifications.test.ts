// Dec 3 batch 47, slice S4 — note 3 ("Someone asks you to approve", approvers told when they're made an approver)
// and note 12 (turning off a task, a project, or a kind; email mute links).
import assert from "node:assert/strict";
import { test } from "node:test";
import { inboxReviewHref } from "../src/approver-review";
import { inboxCategory } from "../src/inbox";
import { firstProjectsFromPlaces, labelInboxWith, type InboxItem } from "../src/api/inbox/model";
import { muteResultFrom, mutesFromRows } from "../src/api/notifications/model";
import {
  MUTE_LINK_DAYS,
  emailMuteTargets,
  inboxMuteTargets,
  isMuteScope,
  muteLabel,
  muteLinkUrls,
  muteToastText,
  parseMuteLinkInfo,
} from "../src/notification-mutes";
import {
  NOTIFICATION_KINDS,
  isApproverAdded,
  isNotificationChannel,
  notificationKindLabel,
  notificationKindOf,
  resolveNotificationSettings,
} from "../src/notifications";

const TASK = "0f1e2d3c-4b5a-4968-8776-655443322110";
const PROJECT = "11111111-2222-4333-8444-555555555555";
const ME = "22222222-3333-4444-8555-666666666666";

function item(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id: "item",
    kind: "assigned",
    data: {},
    actorId: null,
    readAt: null,
    archivedAt: null,
    bookmarkedAt: null,
    createdAt: "2026-12-03T10:00:00Z",
    taskId: TASK,
    taskTitle: "Flyer",
    parentTitle: null,
    commentBody: null,
    message: null,
    teamMessage: null,
    statusUpdate: null,
    project: null,
    approval: null,
    emailFrom: null,
    ...overrides,
  };
}

test("the new kind sits before approval decisions, with Slack as a channel", () => {
  const keys = NOTIFICATION_KINDS.map((k) => k.key);
  assert.ok(keys.indexOf("approval_request") >= 0 && keys.indexOf("approval_request") === keys.indexOf("approval") - 1);
  assert.equal(notificationKindLabel("approval_request"), "Someone asks you to approve");
  assert.equal(notificationKindLabel("approval"), "Approval decisions");
  assert.ok(isNotificationChannel("slack") && isNotificationChannel("inbox") && !isNotificationChannel("sms"));
});

test("notificationKindOf mirrors notification_category(); the Filter folds requests into Approvals", () => {
  assert.equal(notificationKindOf({ kind: "approval_requested", data: {} }), "approval_request");
  assert.equal(notificationKindOf({ kind: "approval_requested", data: { event: "approver_added" } }), "approval_request");
  assert.equal(notificationKindOf({ kind: "approval_decided", data: {} }), "approval");
  assert.equal(inboxCategory({ kind: "approval_requested", data: {} }), "approval");
  assert.equal(inboxCategory({ kind: "approval_decided", data: {} }), "approval");
  assert.equal(inboxCategory({ kind: "rule", data: { field_change: true } }), "field_change");
});

test("resolveNotificationSettings follows notification_wanted(): new row, then the older row, then defaults", () => {
  const none = resolveNotificationSettings([], true);
  // Dec 3 batch 47 (S10): Slack is on by default for requests, assignments, mentions, comments (linked people only).
  assert.deepEqual(none.approval_request, { inbox: true, email: false, slack: true }, "requests: Inbox and Slack on, email off");
  assert.deepEqual(none.mention, { inbox: true, email: true, slack: true }, "mention emails follow comment emails");
  const old = resolveNotificationSettings([{ kind: "approval", inbox: false, email: true }], true);
  // Review F9: turning off Approval decisions never turns off Someone asks you to approve.
  assert.deepEqual(old.approval_request, { inbox: true, email: false, slack: true }, "requests ignore the Approvals row");
  assert.deepEqual(old.approval, { inbox: false, email: true, slack: false });
  const both = resolveNotificationSettings([{ kind: "approval", inbox: false, email: true }], true, [
    { kind: "approval_request", channel: "email", enabled: false },
    { kind: "approval_request", channel: "inbox", enabled: true },
    { kind: "assigned", channel: "slack", enabled: true },
    { kind: "comment", channel: "email", enabled: false },
  ]);
  assert.deepEqual(both.approval_request, { inbox: true, email: false, slack: true }, "the new rows win");
  assert.equal(both.assigned.slack, true, "Slack switches come from the new table");
  assert.equal(both.comment.email, true, "the comment email switch stays on the profile");
});

test("a 'made you an approver' item opens the task, not the review page", () => {
  const added = { kind: "approval_requested", data: { event: "approver_added" } };
  assert.ok(isApproverAdded(added));
  assert.ok(!isApproverAdded({ kind: "approval_requested", data: { approval_id: "x" } }));
  assert.ok(!isApproverAdded({ kind: "approval_decided", data: { event: "approver_added" } }));
  assert.equal(inboxReviewHref({ ...added, taskId: TASK, approval: null }, ME), null);
  assert.equal(inboxReviewHref({ kind: "approval_requested", taskId: TASK, approval: null, data: {} }, ME), `/approve/${TASK}`);
  assert.equal(inboxReviewHref({ kind: "approval_requested", taskId: TASK, approval: null }, ME), `/approve/${TASK}`, "callers without data");
});

test("inboxMuteTargets: a task and its first project; messages, status updates, and project items their project", () => {
  assert.deepEqual(inboxMuteTargets(item({ taskProject: { id: PROJECT, name: "Design" } })), {
    task: { id: TASK, name: "Flyer" },
    project: { id: PROJECT, name: "Design" },
  });
  assert.deepEqual(inboxMuteTargets(item()), { task: { id: TASK, name: "Flyer" }, project: null }, "a private task has no project");
  assert.deepEqual(
    inboxMuteTargets(item({ taskId: null, message: { id: "m", threadId: "t", projectId: PROJECT, projectName: "Design" } })),
    { task: null, project: { id: PROJECT, name: "Design" } },
  );
  assert.deepEqual(
    inboxMuteTargets(
      item({ taskId: null, statusUpdate: { id: "s", projectId: PROJECT, projectName: "Design", status: "at_risk", title: null } }),
    ).project,
    { id: PROJECT, name: "Design" },
  );
  assert.deepEqual(
    inboxMuteTargets(item({ taskId: null, teamMessage: { id: "m", threadId: "t", teamId: "team", teamName: "Ops" } })),
    { task: null, project: null },
    "team messages can't be muted",
  );
});

test("labelInboxWith adds each task item's first readable project", () => {
  const places = new Map([[TASK, [{ projectId: PROJECT, projectName: "Design" }, { projectId: "p2", projectName: "Ops" }]]]);
  const projects = firstProjectsFromPlaces(places);
  const [labelled] = labelInboxWith([item()], new Map(), projects);
  assert.deepEqual(labelled.taskProject, { id: PROJECT, name: "Design" });
  const [plain] = labelInboxWith([item({ taskId: null })], new Map(), projects);
  assert.equal(plain.taskProject, undefined);
});

test("toast and Settings wording", () => {
  assert.equal(muteToastText("project", "Design"), "Turned off for project “Design”");
  assert.equal(muteToastText("task", "Flyer"), "Turned off for “Flyer”");
  assert.equal(muteToastText("task", null), "Turned off for this task");
  assert.equal(muteLabel({ scope: "task", name: "Flyer" }), "Task “Flyer”");
  assert.equal(muteLabel({ scope: "project", name: null }), "A project you can no longer open");
  assert.ok(isMuteScope("task") && isMuteScope("project") && !isMuteScope("everything"));
});

test("emailMuteTargets: comment and notification emails only", () => {
  assert.deepEqual(
    emailMuteTargets({ task_id: TASK, comment_id: "c", payload: { kind: "comment", project_id: PROJECT, mentioned: true } }),
    { taskId: TASK, projectId: PROJECT, category: "mention" },
  );
  assert.deepEqual(emailMuteTargets({ task_id: TASK, comment_id: "c", payload: { kind: "comment", project_id: null } }), {
    taskId: TASK,
    projectId: null,
    category: "comment",
  });
  assert.deepEqual(
    emailMuteTargets({ task_id: null, comment_id: null, payload: { kind: "notification", task_id: TASK, project_id: PROJECT, category: "approval_request" } }),
    { taskId: TASK, projectId: PROJECT, category: "approval_request" },
  );
  assert.equal(emailMuteTargets({ task_id: null, comment_id: null, payload: { kind: "notification", team_message_id: "m" } }), null);
  assert.equal(emailMuteTargets({ task_id: TASK, comment_id: null, payload: { kind: "submitter_response" } }), null);
  assert.equal(emailMuteTargets({ task_id: null, comment_id: null, payload: { kind: "digest" } }), null);
});

test("muteLinkUrls point at the signed-in confirm page with the scope picked", () => {
  const token = `alhc_mute_${"a".repeat(64)}`;
  assert.deepEqual(muteLinkUrls("https://app.example.com/", token, { taskId: TASK, projectId: PROJECT }), {
    task: `https://app.example.com/notifications/mute?t=${token}&s=task`,
    project: `https://app.example.com/notifications/mute?t=${token}&s=project`,
  });
  assert.deepEqual(muteLinkUrls("https://app.example.com", token, { taskId: TASK, projectId: null }).project, null);
  assert.equal(MUTE_LINK_DAYS, 7);
});

test("parsers", () => {
  assert.deepEqual(parseMuteLinkInfo({ status: "other_person" }), { status: "other_person" });
  assert.deepEqual(parseMuteLinkInfo(null), { status: "unknown" });
  assert.deepEqual(
    parseMuteLinkInfo({ status: "ok", task: { id: TASK, title: "Flyer" }, project: null, category: "assigned", muted: { task: true } }),
    { status: "ok", task: { id: TASK, name: "Flyer" }, project: null, category: "assigned", muted: { task: true, project: false } },
  );
  assert.deepEqual(muteResultFrom({ mute_id: "m", scope: "task", label: "Flyer", created: false }), {
    muteId: "m",
    scope: "task",
    name: "Flyer",
    created: false,
  });
  assert.equal(muteResultFrom({ status: "expired" }), null);
  const mutes = mutesFromRows(
    [
      { id: "a", scope: "task", task_id: TASK, project_id: null, created_at: "2026-12-01T00:00:00Z" },
      { id: "b", scope: "project", task_id: null, project_id: PROJECT, created_at: "2026-12-02T00:00:00Z" },
      { id: "c", scope: "task", task_id: null, project_id: null, created_at: "2026-11-30T00:00:00Z" },
    ],
    new Map([[TASK, "Flyer"]]),
    new Map(),
  );
  assert.deepEqual(
    mutes.map((m) => [m.id, m.name]),
    [
      ["b", null],
      ["a", "Flyer"],
      ["c", null],
    ],
    "newest first; names only for what the person can still open",
  );
});
