// Nov 29 batch 46: the Review tab cleanup (task-review-tab.tsx; docs/design/review-tab/), rendered on the
// server: one status line with one main button at the top, the reviewer's feedback first next to a smaller
// preview, the real file name (never the storage hash), pins and comments that pair up, and the files and
// rounds as collapsed history below.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { ToastProvider } from "@/components/toast";
import { TaskReviewTab } from "@/components/task/task-review-tab";
import type { Profile } from "@alhc/core/api/people/model";
import type { ApprovalRound, TaskApprovalInfo, TaskDetail } from "@alhc/core/api/task-pane/model";
import type { TaskReviewRound } from "@alhc/core/review-checks";

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/projects/p1/list">
        <SearchParamsContext.Provider value={new URLSearchParams() as never}>
          <ToastProvider>{node}</ToastProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
}

const people: Profile[] = [
  { id: "avi", email: "avi@example.com", full_name: "Avi W.", avatar_url: null },
  { id: "cg", email: "cg@example.com", full_name: "CA Green", avatar_url: null },
];

const round = (over: Partial<ApprovalRound>): ApprovalRound => ({
  id: "r2",
  number: 2,
  status: "pending",
  mode: "any",
  finalText: null,
  attachmentIds: ["a1", "a2"],
  moreSteps: false,
  afterApproval: "complete",
  moveSectionId: null,
  moveSectionName: null,
  dueOn: "2026-12-11",
  sentBy: "cg",
  sentAt: "2026-12-09T10:14:00Z",
  decidedBy: null,
  decidedAt: null,
  acknowledgedAt: null,
  withdrawnAt: null,
  requests: [
    {
      id: "q2",
      subtaskId: null,
      approverId: "avi",
      requestedBy: "cg",
      ruleName: null,
      note: null,
      status: "pending",
      decidedAt: null,
      decisionNote: null,
      createdAt: "2026-12-09T10:14:00Z",
      roundId: "r2",
    },
  ],
  ...over,
});

const round1 = round({
  id: "r1",
  number: 1,
  status: "changes_requested",
  sentAt: "2026-12-05T10:00:00Z",
  decidedAt: "2026-12-08T10:00:00Z",
  requests: [
    {
      id: "q1",
      subtaskId: null,
      approverId: "avi",
      requestedBy: "cg",
      ruleName: null,
      note: null,
      status: "changes_requested",
      decidedAt: "2026-12-08T10:00:00Z",
      decisionNote: "✗ holiday-flyer-v2.png: Logo crowding the footer.\n✓ holiday-flyer-print.pdf: approved",
      createdAt: "2026-12-05T10:00:00Z",
      roundId: "r1",
    },
  ],
});

const approval = (rounds: ApprovalRound[]): TaskApprovalInfo => ({
  approverIds: ["avi"],
  mode: "any",
  dueOn: "2026-12-11",
  status: rounds[0]?.status === "pending" ? "pending" : "changes_requested",
  paused: false,
  waitingOnMe: true,
  rounds,
});

function task(overrides: Partial<TaskDetail> = {}): TaskDetail {
  return {
    id: "t1",
    title: "Holiday party flyer",
    kind: "approval",
    notes: null,
    completedAt: null,
    startOn: null,
    dueOn: null,
    startAt: null,
    dueAt: null,
    timeZone: null,
    recurrence: null,
    recurrenceSeq: 1,
    nextOccurrenceId: null,
    dependencies: [],
    hiddenBlockers: 0,
    editableProjectIds: ["p1"],
    assigneeId: "cg",
    homeProjectId: "p1",
    createdAt: "2026-11-18T00:00:00Z",
    updatedAt: "2026-11-18T00:00:00Z",
    source: "manual",
    requestLabel: null,
    canAssignRequestNumber: false,
    submission: null,
    submitterResponses: false,
    replyThread: null,
    approvals: [],
    approval: approval([round({}), round1]),
    projectNumbers: {},
    subtasks: [],
    parentTaskId: null,
    ancestors: [],
    isSubtask: false,
    memberships: [{ projectId: "p1", projectName: "Marketing Requests", sectionId: "s1", sections: [{ id: "s1", name: "Design" }] }],
    fields: [],
    fieldValues: {},
    followerIds: [],
    attachments: [
      { id: "a1", fileName: "holiday-flyer-v2.png", contentType: "image/png", sizeBytes: 2100000, uploadedBy: "cg", createdAt: "2026-12-09T00:00:00Z" },
      { id: "a2", fileName: "holiday-flyer-print.pdf", contentType: "application/pdf", sizeBytes: 4800000, uploadedBy: "cg", createdAt: "2026-12-09T00:00:00Z" },
    ],
    attachmentLinks: [],
    comments: [],
    commentTotal: 0,
    olderComments: null,
    stories: [],
    mentionTeams: [],
    viewerRole: "editor",
    memberRoles: { avi: "commenter", cg: "editor" },
    tagIds: [],
    isPrivate: false,
    privateReaderIds: [],
    externalReview: {
      reviewer: { email: "sarah.k@glenoaks-al.com", name: "Sarah K.", source: "task" },
      saved: { email: "sarah.k@glenoaks-al.com", name: "Sarah K." },
      plan: { order: "sequential", dueOn: "2026-12-15" },
      latest: null,
    },
    ...overrides,
  };
}


// The screenshots: a plain task sent to an outside reviewer, who asked for changes with one pin, on a file
// whose stored name is a hash.
const HASH = "10dd4d1d892e0cdb4f7a91c2e3b5d6f0.png";
const outsideRound: TaskReviewRound = {
  id: "o1",
  round: 1,
  status: "changes_requested",
  recipientEmail: "tester@client.com",
  recipientName: "Tester",
  message: null,
  senderId: "avi",
  createdAt: "2026-11-23T10:00:00Z",
  expiresAt: "2026-12-23T10:00:00Z",
  decidedAt: "2026-11-24T10:00:00Z",
  decisionNote: null,
  lastViewedAt: null,
  draftSavedAt: null,
  assets: [{ id: "as1", attachmentId: "h1", name: HASH, contentType: "image/png", size: 1000 }],
  pins: [{ number: 1, assetId: "as1", page: null, x: 0.2, y: 0.6, time: null, body: "Make the scrubs AL scrubs" }],
  files: [],
};
const screenshotTask = () =>
  task({
    kind: "task",
    approval: null,
    assigneeId: "avi",
    attachments: [{ id: "h1", fileName: HASH, contentType: "image/png", sizeBytes: 1000, uploadedBy: "avi", createdAt: "2026-11-23T00:00:00Z" }],
    externalReview: {
      reviewer: { email: "tester@client.com", name: "Tester", source: "latest" },
      saved: null,
      latest: {
        id: "o1",
        round: 1,
        status: "changes_requested",
        recipientEmail: "tester@client.com",
        recipientName: "Tester",
        createdAt: "2026-11-23T10:00:00Z",
        decidedAt: "2026-11-24T10:00:00Z",
        nudgedAt: null,
        createdBy: "avi",
      },
    },
  });

test("the screenshot's state: one status line and one button, the feedback first, the history closed", () => {
  const html = render(<TaskReviewTab task={screenshotTask()} profiles={people} memberId="avi" initialOutsideRounds={[outsideRound]} />);
  // One status line, amber (outside reviewer), saying what happens next and who acts, with one main button.
  assert.match(html, /data-review-status="outside"/);
  assert.match(html, /data-review-next="">Tester asked for changes\. Upload a new version and send round 2\.</);
  assert.equal((html.match(/data-review-action=/g) ?? []).length, 1, "exactly one main button");
  assert.match(html, /data-review-action="send_outside"[^>]*>.*Upload new version/);
  // The status isn't repeated: no reviewer card, no status pill; the round's outcome is only in the closed history.
  assert.doesNotMatch(html, /data-review-card=/);
  assert.equal((html.match(/asked for changes/gi) ?? []).length, 1);
  const history = html.indexOf('data-review-disclosure="history"');
  assert.ok(history > 0);
  assert.ok(html.indexOf("Changes requested by Tester") > history, "the round's outcome sits inside the history");
  assert.doesNotMatch(html, /<details[^>]*open/, "history starts closed");
  // Order: status → feedback (the reviewer's comment) → preview → comment box is inside the feedback, after it → history.
  const status = html.indexOf("data-review-status=");
  const feedback = html.indexOf("data-review-feedback=");
  const comment = html.indexOf("Make the scrubs AL scrubs");
  const box = html.indexOf("data-review-comment-box=");
  const preview = html.indexOf("data-review-preview=");
  assert.ok(status < feedback && feedback < comment && comment < box && box < preview && preview < history);
  // The real file name, never the hash (the hash only as the tooltip of the label).
  assert.match(html, /Feedback<span class="font-normal text-zinc-500"> on Image 1 · PNG<\/span>/);
  assert.match(html, /data-review-file-name="">Image 1 · PNG</);
  assert.doesNotMatch(html, />10dd4d1d892e0cdb/);
  // The round is obvious: on the status line and under the preview.
  assert.match(html, /data-review-round-chip="">Round 1</);
  assert.match(html, /· Round 1 version/);
  // Talk stays on the comment box.
  assert.match(html, /data-review-comment-box=""/);
});

test("a pinned comment is a button that shows its pin; the pin on the file carries the same key", () => {
  const html = render(<TaskReviewTab task={screenshotTask()} profiles={people} memberId="avi" initialOutsideRounds={[outsideRound]} />);
  assert.match(html, /<li id="review-comment-t1-outside-o1-1" data-review-comment="outside"/);
  assert.match(html, /<button type="button" aria-pressed="false" aria-label="Comment 1 by Tester: Make the scrubs AL scrubs\. Show it on the file\."/);
  assert.match(html, /data-pin-key="outside:o1:1"/);
  assert.match(html, /data-pin-key="outside:o1:1" aria-pressed="false"/, "the pin says whether its comment is shown");
  // The outside reviewer's role label stays amber, the team's blue.
  assert.match(html, /data-role-tag="outside" class="[^"]*bg-amber-100/);
});

test("a team approver round still reads blue, and someone who can't act gets no button", () => {
  const html = render(<TaskReviewTab task={task()} profiles={people} memberId="cg" />);
  assert.match(html, /data-review-status="team" data-review-status-tone="blue"/);
  assert.match(html, /data-role-tag="team" class="[^"]*bg-\[#dfe8f8\]/);
  // cg is an Editor: "Waiting on Avi" needs nothing from them.
  assert.doesNotMatch(html, /data-review-action=/);
  // Two files: the files list is collapsed history with each reviewer's chip, plus a small switcher.
  assert.match(html, /data-review-disclosure="files"/);
  assert.match(html, /data-review-file-switch=""/);
  assert.match(html, /File 1 of 2/);
});

test("the approver's own decision sits under the feedback; no separate file comment box for them", () => {
  const html = render(<TaskReviewTab task={task()} profiles={people} memberId="avi" />);
  const feedback = html.indexOf("Logo crowding the footer.");
  const mine = html.indexOf("data-review-my-decision=");
  assert.ok(feedback > 0 && feedback < mine);
  // Dec 3 batch 47 (note 8): one decision panel; the approver comments through pins and its message.
  assert.doesNotMatch(html, /data-review-comment-box=/);
  // Dec 3 batch 47 (review fix): the panel is open below, so the status line offers no "Review the files".
  assert.doesNotMatch(html, /data-review-action="review"/);
  // The header's file switcher moves between the files (the panel has none of its own).
  assert.match(html, /data-review-file-switch=""/);
});

test("a rejected team round keeps its Sent date; a failed outside email drops it", () => {
  const rejected = round({
    status: "rejected",
    decidedAt: "2026-12-10T10:00:00Z",
    requests: [{ ...round({}).requests[0], status: "rejected", decidedAt: "2026-12-10T10:00:00Z" }],
  });
  const html = render(
    <TaskReviewTab task={task({ approval: { ...approval([rejected]), status: "rejected", paused: false } })} profiles={people} memberId="cg" />,
  );
  assert.match(html, /data-review-status-tone="red"/);
  assert.match(html, /data-review-status-detail="">Sent <time/);
  const failed = screenshotTask();
  failed.externalReview!.latest = { ...failed.externalReview!.latest!, status: "pending", decidedAt: null, emailStatus: "failed" };
  const html2 = render(<TaskReviewTab task={failed} profiles={people} memberId="avi" initialOutsideRounds={[{ ...outsideRound, status: "pending", decidedAt: null, pins: [] }]} />);
  assert.match(html2, /data-review-next="">The email to Tester didn’t go out\./);
  assert.doesNotMatch(html2, /data-review-status-detail="">Sent/);
});
