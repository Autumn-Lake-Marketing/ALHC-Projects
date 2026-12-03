// Batch 47 (S3: notes 6a, 9, 10): file chips that open the Review tab — in comments, in task names, in the
// approval history — and the history as thumbnails and a version timeline. Rendered on the server.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { ShellProvider } from "@/components/shell/shell-context";
import { ToastProvider } from "@/components/toast";
import { ProjectAccessProvider } from "@/components/project/project-access";
import { FileChip, fileChipLabel } from "@/components/task/file-chip";
import { REVIEW_FOCUS_FRESH_MS, requestReviewFocus, takeReviewFocus } from "@/components/task/review-focus";
import { TaskActivity } from "@/components/task/task-activity";
import { TaskReviewTab } from "@/components/task/task-review-tab";
import { TaskTitleText } from "@/components/task/title-text";
import { VersionTimeline } from "@/components/task/version-timeline";
import { ApprovalTaskBanner } from "@/components/task/task-approval-banner";
import { DEFAULT_SIDEBAR_PREFS } from "@/lib/sidebar-prefs";
import { versionTimeline } from "@alhc/core/version-timeline";
import type { Profile } from "@alhc/core/api/people/model";
import type { ApprovalRound, TaskApprovalInfo, TaskComment, TaskDetail } from "@alhc/core/api/task-pane/model";

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const member = { id: "avi", email: "avi@example.com", name: "Avi W.", avatarUrl: null };

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/projects/p1/list">
        <SearchParamsContext.Provider value={new URLSearchParams() as never}>
          <ShellProvider member={member as never} isWorkspaceAdmin={false} workspace={{ name: "ALHC", logoUrl: null }} initialSidebar={DEFAULT_SIDEBAR_PREFS}>
            <ToastProvider>
              <ProjectAccessProvider role="editor">{node}</ProjectAccessProvider>
            </ToastProvider>
          </ShellProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
}

const people: Profile[] = [
  { id: "avi", email: "avi@example.com", full_name: "Avi W.", avatar_url: null },
  { id: "cg", email: "cg@example.com", full_name: "CA Green", avatar_url: null },
  { id: "sam", email: "sam@example.com", full_name: "Sam Approver", avatar_url: null },
];
const nameOf = (id: string | null) => people.find((p) => p.id === id)?.full_name ?? "Someone";

const PHOTO = "Photo May 06 2026, 5 41 54 PM.jpg";

const round = (over: Partial<ApprovalRound>): ApprovalRound => ({
  id: "r2",
  number: 2,
  status: "changes_requested",
  mode: "any",
  finalText: "hwo about now",
  attachmentIds: ["a1"],
  moreSteps: false,
  afterApproval: "complete",
  moveSectionId: null,
  moveSectionName: null,
  dueOn: null,
  sentBy: "avi",
  sentAt: "2026-12-02T10:00:00Z",
  decidedBy: "sam",
  decidedAt: "2026-12-02T12:00:00Z",
  acknowledgedAt: null,
  withdrawnAt: null,
  requests: [
    {
      id: "q2",
      subtaskId: null,
      approverId: "sam",
      requestedBy: "avi",
      ruleName: null,
      note: null,
      status: "changes_requested",
      decidedAt: "2026-12-02T12:00:00Z",
      decisionNote: `✗ ${PHOTO}: Stiull no`,
      createdAt: "2026-12-02T10:00:00Z",
      roundId: "r2",
    },
  ],
  ...over,
});

const round1 = round({
  id: "r1",
  number: 1,
  finalText: null,
  sentAt: "2026-12-01T10:00:00Z",
  acknowledgedAt: "2026-12-02T09:00:00Z",
  requests: [
    {
      id: "q1",
      subtaskId: null,
      approverId: "sam",
      requestedBy: "avi",
      ruleName: null,
      note: null,
      status: "changes_requested",
      decidedAt: "2026-12-01T12:00:00Z",
      decisionNote: `✗ ${PHOTO}: Make it better`,
      createdAt: "2026-12-01T10:00:00Z",
      roundId: "r1",
    },
  ],
});

const approval = (rounds: ApprovalRound[]): TaskApprovalInfo => ({
  approverIds: ["sam"],
  mode: "any",
  dueOn: null,
  status: "changes_requested",
  paused: false,
  waitingOnMe: false,
  rounds,
});

const comment = (over: Partial<TaskComment>): TaskComment => ({
  id: "c1",
  authorId: "avi",
  ruleName: null,
  body: "",
  createdAt: "2026-12-02T13:00:00Z",
  editedAt: null,
  deleted: false,
  mentionIds: [],
  reactions: [],
  email: null,
  ...over,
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
    assigneeId: "avi",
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
    attachments: [{ id: "a1", fileName: PHOTO, contentType: "image/jpeg", sizeBytes: 2100000, uploadedBy: "avi", createdAt: "2026-12-01T00:00:00Z" }],
    attachmentLinks: [],
    comments: [],
    commentTotal: 0,
    olderComments: null,
    stories: [],
    mentionTeams: [],
    viewerRole: "editor",
    memberRoles: { avi: "editor", sam: "commenter", cg: "editor" },
    tagIds: [],
    isPrivate: false,
    privateReaderIds: [],
    externalReview: null,
    ...overrides,
  } as TaskDetail;
}

// --- FileChip ---------------------------------------------------------------------------------------------

test("FileChip: a real link to the file that opens the Review tab on a plain click", () => {
  const html = render(<FileChip file={{ id: "a1", name: PHOTO, contentType: "image/jpeg" }} taskId="t1" />);
  assert.match(html, /^<a href="\/attachments\/a1\?preview=1" target="_blank" rel="noopener noreferrer" data-file-chip="a1" data-file-chip-task="t1"/);
  assert.match(html, /aria-label="Open Photo May 06 2026, 5 41 54 PM\.jpg in the Review tab"/);
  assert.match(html, /<span class="truncate">Photo May 06 2026, 5 41 54 PM\.jpg<\/span><\/a>/);
  // Inside a row's link: a span (one tab stop per row).
  const nested = render(<FileChip file={{ id: "a1", name: PHOTO }} taskId="t1" nested />);
  assert.match(nested, /^<span role="link" tabindex="-1" data-file-chip="a1"/);
  // No task: opens the file, as before.
  assert.equal(fileChipLabel("x.pdf", false), "Open x.pdf");
  assert.doesNotMatch(render(<FileChip file={{ id: "a1", name: PHOTO }} taskId={null} />), /data-file-chip-task/);
  // A storage hash never shows as the name.
  assert.match(render(<FileChip file={{ id: "h", name: "10dd4d1d892e0cdb4f7a91c2e3b5d6f0.png", contentType: "image/png" }} taskId="t1" />), />Image 1 · PNG</);
});

test("review focus: a request waits for its task's pane, ignores other tasks, and goes stale", () => {
  requestReviewFocus({ taskId: "t1", attachmentId: "a1", roundKey: "team:r1", highlightKey: "comment:c1" });
  assert.equal(takeReviewFocus("t2"), null, "another task doesn't take it");
  assert.deepEqual(takeReviewFocus("t1"), { taskId: "t1", attachmentId: "a1", roundKey: "team:r1", highlightKey: "comment:c1" });
  assert.equal(takeReviewFocus("t1"), null, "taken once");
  requestReviewFocus({ taskId: "t1", attachmentId: null });
  assert.equal(takeReviewFocus("t1", Date.now() + REVIEW_FOCUS_FRESH_MS + 1), null, "forgotten after a while");
});

// --- 6a: comments ------------------------------------------------------------------------------------------

test("6a: a comment posted on a file starts with a chip that opens it in the Review tab", () => {
  const t = task({
    comments: [
      comment({ id: "c1", body: `${PHOTO}: Awesome this is so great very happy` }),
      comment({ id: "c2", body: "Unknown.png: stays text" }),
      comment({ id: "c3", authorId: null, ruleName: "Triage", body: `${PHOTO}: from an automation` }),
    ],
    commentTotal: 3,
  });
  const html = render(<TaskActivity task={t} profiles={people} memberId="avi" />);
  assert.match(html, /<a href="\/attachments\/a1\?preview=1"[^>]*data-file-chip="a1" data-file-chip-task="t1"[^>]*>.*?Photo May 06 2026, 5 41 54 PM\.jpg<\/span><\/a><span class="sr-only">:<\/span> Awesome this is so great very happy/);
  assert.match(html, /Unknown\.png: stays text/);
  assert.equal((html.match(/data-file-chip="a1"/g) ?? []).length, 1, "an automation's comment isn't chipped");
});

test("6a: an outside reviewer's answer chips each pinned file, keyed to its pin", () => {
  const t = task({
    kind: "task",
    approval: null,
    comments: [
      comment({
        id: "c9",
        authorId: null,
        body: `Requested changes (review v1)\n\nFeedback:\n1. ${PHOTO}: Bigger logo\n\nFiles sent back: notes.txt`,
        reviewCheckId: "o1",
        email: { direction: "received", address: "sarah@client.com", subject: "Review v1" } as TaskComment["email"],
      }),
    ],
    commentTotal: 1,
  });
  const html = render(<TaskActivity task={t} profiles={people} memberId="avi" />);
  assert.match(html, /data-review-answer-line="1">1\. <a href="\/attachments\/a1\?preview=1"[^>]*data-file-chip="a1"/);
  assert.match(html, /<\/a>: Bigger logo/);
});

// --- 9: task names -----------------------------------------------------------------------------------------

test("9: a feedback subtask's file chip belongs to its parent (the parent's Review tab)", () => {
  const html = render(
    <TaskTitleText title={`Make it better — ${PHOTO}`} assets={[{ id: "a1", name: PHOTO, contentType: "image/jpeg", taskId: "parent", roundKey: "team:r1" }]} />,
  );
  assert.match(html, /data-file-chip="a1" data-file-chip-task="parent" data-title-asset="a1"/);
  const list = fs.readFileSync(new URL("../../src/components/task/task-subtasks.tsx", import.meta.url), "utf8");
  assert.match(list, /closest\("a, \[data-file-chip\], \[data-title-mention\]"\)/, "clicking a chip in a subtask row never starts a rename");
});

// --- Review tab: focus and older rounds --------------------------------------------------------------------

test("Review tab: a chip's focus shows its round, its file, and lights up the comment", () => {
  const t = task({ comments: [comment({ id: "c1", body: `${PHOTO}: Love it` })], commentTotal: 1 });
  const html = render(
    <TaskReviewTab task={t} profiles={people} memberId="avi" focus={{ taskId: "t1", attachmentId: "a1", roundKey: "team:r1", highlightKey: "team:q1", seq: 1 }} />,
  );
  assert.match(html, /data-review-older-round="team:r1"/);
  assert.match(html, /Round 1 · v1<\/b>, an older version/);
  assert.match(html, /data-review-back-latest="">Back to the latest/);
  assert.match(html, /data-review-comment="team" data-active=""/, "the comment the chip pointed at is lit up");
  // Feedback on any round becomes a subtask here.
  assert.match(html, /data-feedback-subtask=""/);
  // The history is the version timeline, with the round on screen marked.
  assert.match(html, /data-review-disclosure="history"/);
  assert.match(html, /<li class="version-timeline-item" data-tone="amber" data-version-point="team:r1"><span class="version-timeline-dot" aria-hidden="true"><\/span><button type="button" class="version-timeline-row" aria-current="true"/);

  const latest = render(<TaskReviewTab task={t} profiles={people} memberId="avi" />);
  assert.doesNotMatch(latest, /data-review-older-round/);
  assert.match(latest, /data-version-point="team:r2"><span class="version-timeline-dot" aria-hidden="true"><\/span><button type="button" class="version-timeline-row" aria-current="true"/);
});

// --- 10: the version timeline ------------------------------------------------------------------------------

test("10: the history is thumbnails and a version timeline; a point opens its round", () => {
  const points = versionTimeline([round({}), round1], [], task().attachments, (id) => nameOf(id));
  const html = renderToStaticMarkup(<VersionTimeline points={points} onOpen={() => {}} nameOf={nameOf} memberId="avi" />);
  assert.match(html, /<ul class="mb-2 flex gap-1\.5 overflow-x-auto pb-1" aria-label="Versions" data-version-strip="">/);
  assert.match(html, /<ol class="version-timeline" aria-label="Approval history" data-version-timeline="">/);
  assert.equal((html.match(/class="version-timeline-item"/g) ?? []).length, 2);
  assert.match(html, /data-current="" data-tone="amber" data-version-point="team:r2"/);
  assert.match(html, /Round 2 · v1<\/span><span class="chip shrink-0">Current<\/span>/, "same files: the same version");
  assert.match(html, /src="\/attachments\/a1\?preview=1"/, "an image's own thumbnail");
  assert.match(html, /Sent by you · <time/);
  assert.match(html, /“hwo about now”/);
  assert.match(html, /data-role-tag="team"[^>]*>Team approver<\/span><span class="min-w-0 break-words"><span class="font-medium text-zinc-800">Sam<\/span> · Requested changes · 1 note/);
  assert.doesNotMatch(html, /marked received/, "no 'feedback received' step any more (note 11)");
  assert.doesNotMatch(html, /Stiull no/, "no quoted decision notes in the history");
});

test("10: the Team approver block's History is the timeline", () => {
  const html = render(<ApprovalTaskBanner task={task()} profiles={people} memberId="avi" />);
  assert.match(html, /data-approval-history=""/);
  assert.match(html, /History · 2 rounds/);
  assert.match(html, /data-version-timeline=""/);
  assert.doesNotMatch(html, /“✗ Photo/, "the raw decision note isn't quoted");
});
