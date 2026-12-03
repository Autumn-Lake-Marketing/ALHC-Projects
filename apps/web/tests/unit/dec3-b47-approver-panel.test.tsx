// Dec 3 batch 47 (slice S2, Avi's notes 5, 6b, 8): the team approver's ONE decision panel (Approve / Request
// changes, one message, pins on the file, Reject), drawn beside the file on the review page and Expand (never
// over it), in the Review tab, and in the task's Team approver block — and the round's sender never decides.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { ToastProvider } from "@/components/toast";
import { ShellProvider } from "@/components/shell/shell-context";
import { ApproverReview } from "@/components/task/approver-review";
import { TaskReviewTab } from "@/components/task/task-review-tab";
import { ApprovalTaskBanner } from "@/components/task/task-approval-banner";
import { ReviewViewer } from "@/components/review/review-viewer";
import { DEFAULT_SIDEBAR_PREFS } from "@/lib/sidebar-prefs";
import type { Profile } from "@alhc/core/api/people/model";
import type { ApprovalRound, TaskApprovalInfo, TaskDetail } from "@alhc/core/api/task-pane/model";

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const member = { id: "avi", email: "avi@example.com", name: "Avi W.", avatarUrl: null };

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/projects/p1/list">
        <SearchParamsContext.Provider value={new URLSearchParams() as never}>
          <ShellProvider member={member as never} isWorkspaceAdmin={false} workspace={{ name: "ALHC", logoUrl: null }} initialSidebar={DEFAULT_SIDEBAR_PREFS}>
            <ToastProvider>{node}</ToastProvider>
          </ShellProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
}

const source = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");

const people: Profile[] = [
  { id: "avi", email: "avi@example.com", full_name: "Avi W.", avatar_url: null },
  { id: "cg", email: "cg@example.com", full_name: "CA Green", avatar_url: null },
  { id: "dee", email: "dee@example.com", full_name: "Dee Mate", avatar_url: null },
];

const request = (id: string, approverId: string) => ({
  id,
  subtaskId: null,
  approverId,
  requestedBy: "cg",
  ruleName: null,
  note: null,
  status: "pending" as const,
  decidedAt: null,
  decisionNote: null,
  createdAt: "2026-12-09T10:14:00Z",
  roundId: "r1",
});

const round = (over: Partial<ApprovalRound> = {}): ApprovalRound => ({
  id: "r1",
  number: 1,
  status: "pending",
  mode: "any",
  finalText: null,
  attachmentIds: ["a1", "a2"],
  moreSteps: false,
  afterApproval: "complete",
  moveSectionId: null,
  moveSectionName: null,
  dueOn: null,
  sentBy: "cg",
  sentAt: "2026-12-09T10:14:00Z",
  decidedBy: null,
  decidedAt: null,
  acknowledgedAt: null,
  withdrawnAt: null,
  requests: [request("q1", "avi")],
  ...over,
});

const approval = (rounds: ApprovalRound[], approverIds = ["avi"]): TaskApprovalInfo => ({
  approverIds,
  mode: "any",
  dueOn: null,
  status: "pending",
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
    approval: approval([round()]),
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
      { id: "a1", fileName: "holiday-flyer.png", contentType: "image/png", sizeBytes: 2100000, uploadedBy: "cg", createdAt: "2026-12-09T00:00:00Z" },
      { id: "a2", fileName: "holiday-flyer.pdf", contentType: "application/pdf", sizeBytes: 4800000, uploadedBy: "cg", createdAt: "2026-12-09T00:00:00Z" },
    ],
    attachmentLinks: [],
    comments: [],
    commentTotal: 0,
    olderComments: null,
    stories: [],
    mentionTeams: [],
    viewerRole: "editor",
    memberRoles: { avi: "editor", cg: "editor", dee: "editor" },
    tagIds: [],
    isPrivate: false,
    privateReaderIds: [],
    ...overrides,
  } as TaskDetail;
}

const textareas = (html: string) => html.match(/<textarea/g)?.length ?? 0;

test("note 8: one decision panel — two choices, one message box, Reject, and no per-file stack", () => {
  const t = task();
  const html = render(<ApproverReview variant="full" taskId="t1" requestId="q1" round={t.approval!.rounds[0]} attachments={t.attachments} assigneeName="CA" />);
  assert.match(html, /data-approver-decision="full"/);
  assert.equal(textareas(html), 1, "the message is the only box until a pin is dropped");
  assert.match(html, /Message to CA<span[^>]*> \(optional\)/);
  assert.match(html, /role="radiogroup" aria-label="Your decision"/);
  assert.equal(html.match(/role="radio"/g)?.length, 2);
  assert.match(html, /data-approver-choice-option="approved"[^>]*>.*Approve<\/button>/);
  assert.match(html, /data-approver-choice-option="changes_requested"/);
  assert.match(html, /data-approver-reject=""/, "Reject stays");
  assert.match(html, /<button type="button" disabled="" class="btn-primary[^"]*" data-approver-submit="">/, "Submit waits for a choice");
  assert.match(html, /Choose Approve or Request changes\./);
  assert.match(html, /Click the file to pin a comment on it\./);
  for (const gone of ["Approve file", "Approve this file", "Has feedback", "Or leave feedback", "Note for the assignee", "Next file to review", "reviewed</"]) {
    assert.ok(!html.includes(gone), `no "${gone}"`);
  }
  // Talk stays on the message box.
  assert.match(source("src/components/task/approver-review.tsx"), /<TalkButton dictation=\{talk\}/);
});

test("note 5: on the review page and Expand the panel sits beside the file, never on top of it", () => {
  const t = task();
  const html = render(<ApproverReview variant="full" taskId="t1" requestId="q1" round={t.approval!.rounds[0]} attachments={t.attachments} intro={<p data-intro="">Details</p>} />);
  const aside = html.indexOf("data-approver-aside=");
  const decision = html.indexOf('data-approver-decision="full"');
  const preview = html.indexOf("data-approver-preview=");
  assert.ok(preview > 0 && aside > preview && decision > aside, "the file first, then its aside with the decision");
  assert.match(html, /class="[^"]*lg:grid-cols-\[minmax\(0,1fr\)_22rem\][^"]*" data-approver-grid=""/);
  assert.match(html, /aria-label="Your decision" data-approver-aside=""/);
  assert.match(html, /class="min-w-0 lg:sticky lg:top-0[^"]*"/, "sticky beside the file only on wide screens");
  assert.doesNotMatch(html, /sticky bottom-0/, "no bar over the image");
  assert.match(html, /class="[^"]*max-h-\[45vh\][^"]*" data-approver-preview=""/, "a capped preview on phones, so the panel follows on the first screen");
  assert.match(html, /rounded-\[10px\] border border-zinc-200 bg-white p-3\.5/, "its own clear surface and border");
  assert.ok(html.indexOf("data-intro") < preview, "the details stay above, full width");
});

test("Review tab: the pending approver decides in the panel; no separate file comment box for them", () => {
  const html = render(<TaskReviewTab task={task()} profiles={people} memberId="avi" />);
  assert.match(html, /data-review-my-decision=""/);
  assert.match(html, /data-approver-decision="panel"/);
  assert.doesNotMatch(html, /data-review-comment-box=/);
  assert.equal(html.match(/Team approver<span class="normal-case"> · You<\/span>/g)?.length, 1, "one tag, drawn by the tab");
  // The file under the panel takes pins (the viewer is pickable).
  assert.match(html, /relative inline-block max-w-full cursor-crosshair/);
});

test("note 6b: the round's sender gets no decision and no approver feedback box, only a note", () => {
  // CA sent the round and is (on an older round) also asked: still no decision for them.
  const t = task({ approval: approval([round({ requests: [request("q1", "avi"), request("q9", "cg")] })], ["avi", "cg"]) });
  const html = render(<TaskReviewTab task={t} profiles={people} memberId="cg" />);
  assert.doesNotMatch(html, /data-review-my-decision=/);
  assert.doesNotMatch(html, /data-review-comment-box=/);
  assert.match(html, /data-review-sent-by-me="">You sent this round, so you don’t decide on it\. Add notes as a normal comment below\./);
  assert.match(html, /data-review-next="">You sent round 1\. Waiting on/);
  assert.doesNotMatch(html, /cursor-crosshair/, "nothing to pin");
  // A teammate who neither sent nor approves still comments on the file.
  const mate = render(<TaskReviewTab task={task()} profiles={people} memberId="dee" />);
  assert.match(mate, /data-review-comment-box=""/);
  assert.doesNotMatch(mate, /data-review-my-decision=/);
});

test("note 6b: the Team approver block offers the sender no decision, only a hand-off", () => {
  const t = task({ approval: approval([round({ requests: [request("q1", "avi"), request("q9", "cg")] })], ["avi", "cg"]) });
  const html = render(<ApprovalTaskBanner task={t} profiles={people} memberId="cg" />);
  assert.doesNotMatch(html, /role="group" aria-label="Your decision"/);
  assert.match(html, /data-approval-sender-note=""/);
  assert.match(html, /You sent this for approval, so you can’t decide on it\./);
  assert.match(html, /Hand off…/);
  const approver = render(<ApprovalTaskBanner task={t} profiles={people} memberId="avi" />);
  assert.match(approver, /role="group" aria-label="Your decision"/);
  assert.doesNotMatch(approver, /data-approval-sender-note=/);
});

test("pins carry their tone: amber outside, blue team, dashed blue for a draft", () => {
  const file = { id: "a1", name: "flyer.png", contentType: "image/png", src: "/attachments/a1?media=1", downloadHref: "/attachments/a1?download" };
  const pin = { number: 1, page: null, x: 0.5, y: 0.5, time: null, body: "Bigger" };
  const html = render(
    <ReviewViewer
      file={file}
      pins={[
        { ...pin, key: "o", tone: "outside" },
        { ...pin, key: "t", tone: "team" },
        { ...pin, key: "d", tone: "draft" },
        { ...pin, key: "n" },
      ]}
      activePin={null}
    />,
  );
  assert.match(html, /data-pin-key="o"[^>]*data-pin-tone="outside"[^>]*class="[^"]*bg-amber-500/);
  assert.match(html, /data-pin-key="t"[^>]*data-pin-tone="team"[^>]*class="[^"]*bg-accent-700/);
  assert.match(html, /data-pin-key="d"[^>]*data-pin-tone="draft"[^>]*class="[^"]*border-dashed/);
  assert.match(html, /data-pin-key="n"[^>]*class="[^"]*bg-accent-600/, "no tone: the review page's own look");
});

test("the /approve page leaves the sender out and says why", () => {
  const page = source("src/app/(app)/approve/[taskId]/page.tsx");
  assert.match(page, /const myRequest = viewerOpenRequest\(latest, member\.id\);/);
  assert.match(page, /title="You sent this for approval"/);
  assert.match(page, /data-approve-sent-by-me=""/);
  const client = source("src/components/task/approver-review-page.tsx");
  assert.doesNotMatch(client, /Reject this round…/, "Reject is in the panel itself");
  assert.match(client, /stayAfterApproval && decision === "approved"/);
});
