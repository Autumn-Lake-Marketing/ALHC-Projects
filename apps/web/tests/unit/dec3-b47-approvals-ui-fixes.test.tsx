// Batch 47 review fixes (approvals UI): F3 arrows on the decision radios, F4 a text-only round in the Review
// tab, F5 the pane forgets a used file-chip focus, F6 the round message as feedback, F7 a pill's highlight on
// a pinned decision, F8 a team pin's round, and the screenshot layout fixes (a)–(e).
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
import { TaskActivity } from "@/components/task/task-activity";
import { roundKeyOfComment, TaskReviewTab } from "@/components/task/task-review-tab";
import { ApprovalTaskBanner } from "@/components/task/task-approval-banner";
import { ApprovalSetupDialog } from "@/components/task/approval-setup-dialog";
import { VersionTimeline } from "@/components/task/version-timeline";
import { DEFAULT_SIDEBAR_PREFS } from "@/lib/sidebar-prefs";
import { versionTimeline } from "@alhc/core/version-timeline";
import type { FileComment } from "@alhc/core/review-tab";
import type { Profile } from "@alhc/core/api/people/model";
import type { ApprovalRound, TaskApproval, TaskApprovalInfo, TaskComment, TaskDetail } from "@alhc/core/api/task-pane/model";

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

const source = (file: string) => fs.readFileSync(file, "utf8");

const people: Profile[] = [
  { id: "avi", email: "avi@example.com", full_name: "Avi W.", avatar_url: null },
  { id: "cg", email: "cg@example.com", full_name: "CA Green", avatar_url: null },
  { id: "sam", email: "sam@example.com", full_name: "Sam Approver", avatar_url: null },
];
const nameOf = (id: string | null) => people.find((p) => p.id === id)?.full_name ?? "Someone";

const PHOTO = "Photo May 06 2026, 5 41 54 PM.jpg";

const request = (over: Partial<TaskApproval>): TaskApproval => ({
  id: "q1",
  subtaskId: null,
  approverId: "sam",
  requestedBy: "cg",
  ruleName: null,
  note: null,
  status: "pending",
  decidedAt: null,
  decisionNote: null,
  createdAt: "2026-12-01T10:00:00Z",
  roundId: "r1",
  ...over,
});

const round = (over: Partial<ApprovalRound>): ApprovalRound => ({
  id: "r1",
  number: 1,
  status: "pending",
  mode: "any",
  finalText: null,
  attachmentIds: ["a1"],
  moreSteps: false,
  afterApproval: "complete",
  moveSectionId: null,
  moveSectionName: null,
  dueOn: null,
  sentBy: "cg",
  sentAt: "2026-12-01T10:00:00Z",
  decidedBy: null,
  decidedAt: null,
  acknowledgedAt: null,
  withdrawnAt: null,
  requests: [request({})],
  ...over,
});

const approval = (rounds: ApprovalRound[], over: Partial<TaskApprovalInfo> = {}): TaskApprovalInfo => ({
  approverIds: ["sam"],
  mode: "any",
  dueOn: null,
  status: "changes_requested",
  paused: false,
  waitingOnMe: false,
  rounds,
  ...over,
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
    approval: approval([round({})], { status: "pending", waitingOnMe: true }),
    projectNumbers: {},
    subtasks: [],
    parentTaskId: null,
    ancestors: [],
    isSubtask: false,
    memberships: [{ projectId: "p1", projectName: "Marketing Requests", sectionId: "s1", sections: [{ id: "s1", name: "Design" }] }],
    fields: [],
    fieldValues: {},
    followerIds: [],
    attachments: [{ id: "a1", fileName: PHOTO, contentType: "image/jpeg", sizeBytes: 2100000, uploadedBy: "cg", createdAt: "2026-12-01T00:00:00Z" }],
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

// --- F3 ----------------------------------------------------------------------------------------------------

test("F3: the decision radios keep their arrows; the Review tab ignores arrows a radio group used", () => {
  const panel = source("src/components/task/approver-review.tsx");
  const radioKey = panel.slice(panel.indexOf("function onRadioKey"), panel.indexOf("async function submit"));
  assert.match(radioKey, /e\.preventDefault\(\);[\s\S]*e\.stopPropagation\(\);/, "the arrow key stops at the radio");
  const tab = source("src/components/task/task-review-tab.tsx");
  const onKey = tab.slice(tab.indexOf("function onKeyDown"), tab.indexOf("if (!track && files.length === 0"));
  assert.match(onKey, /e\.defaultPrevented/, "a handled key never also switches the file");
  assert.match(onKey, /closest\('\[role="radiogroup"\]'\)/);
});

// --- F4 ----------------------------------------------------------------------------------------------------

test("F4: a text-only round (a chip or a timeline point) still shows the latest files, not an empty tab", () => {
  const r1 = round({
    status: "changes_requested",
    decidedAt: "2026-12-01T12:00:00Z",
    requests: [request({ status: "changes_requested", decidedAt: "2026-12-01T12:00:00Z", decisionNote: `✗ ${PHOTO}: Bigger` })],
  });
  const r2 = round({ id: "r2", number: 2, attachmentIds: [], finalText: "Copy only", sentAt: "2026-12-02T10:00:00Z", requests: [request({ id: "q2", roundId: "r2" })] });
  const t = task({ approval: approval([r2, r1], { status: "pending" }) });
  const html = render(<TaskReviewTab task={t} profiles={people} memberId="cg" focus={{ taskId: "t1", attachmentId: null, roundKey: "team:r2", seq: 1 }} />);
  assert.doesNotMatch(html, /No files yet\./);
  assert.doesNotMatch(html, /The files show here once the task is sent/);
  assert.doesNotMatch(html, /data-review-older-round/, "the latest files aren't called an older version");
  assert.match(html, /data-review-file-name="">Photo May 06 2026, 5 41 54 PM\.jpg</);
  // The newest point opens "the latest" even without files.
  const tab = source("src/components/task/task-review-tab.tsx");
  assert.match(tab, /setRoundKey\(p\.key === latestKey \|\| p\.current \? null : p\.key\)/);
});

// --- F5 ----------------------------------------------------------------------------------------------------

test("F5: the pane forgets a file chip's focus when the Review tab is left, and never hands it to another task", () => {
  const pane = source("src/components/task/task-detail-panel.tsx");
  const setTab = pane.slice(pane.indexOf("const setTab = (next: PaneTab)"), pane.indexOf("const tabIds = useId()"));
  assert.match(setTab, /if \(next !== "review"\) setReviewFocus\(null\)/);
  assert.match(pane, /focus=\{reviewFocus\?\.taskId === task\.id \? reviewFocus : null\}/);
});

// --- F6 / F7 / F8 ------------------------------------------------------------------------------------------

const pinnedRound = round({
  status: "changes_requested",
  decidedAt: "2026-12-01T12:00:00Z",
  requests: [request({ status: "changes_requested", decidedAt: "2026-12-01T12:00:00Z", decisionNote: "Please redo the colors" })],
});

test("F6: a Request changes with only a message shows it in the Review tab's feedback", () => {
  const t = task({ approval: approval([pinnedRound]) });
  const html = render(<TaskReviewTab task={t} profiles={people} memberId="cg" />);
  assert.doesNotMatch(html, /No feedback on this file yet\./);
  assert.match(html, /data-review-comment="team"/);
  assert.match(html, /Please redo the colors/);
});

test("F7: a feedback pill's team:<request> lights up that approver's row when the note line isn't one", () => {
  const t = task({ approval: approval([pinnedRound]) });
  const html = render(
    <TaskReviewTab task={t} profiles={people} memberId="cg" focus={{ taskId: "t1", attachmentId: "a1", roundKey: "team:r1", highlightKey: "team:q1", seq: 1 }} />,
  );
  assert.match(html, /data-review-comment="team" data-active=""/);
});

test("F8: a team pin row's subtask keeps its round", () => {
  const rounds = [round({ id: "r2", number: 2, requests: [request({ id: "q2", roundId: "r2" })] }), pinnedRound];
  const pinRow = { key: "teampin:p9", role: "team", requestId: "q1" } as FileComment;
  assert.equal(roundKeyOfComment(pinRow, rounds), "team:r1", "before: 'team:' sliced off 'teampin:' and matched nothing");
  assert.equal(roundKeyOfComment({ key: "team:q2", role: "team" } as FileComment, rounds), "team:r2");
  assert.equal(roundKeyOfComment({ key: "outside:o1:2", role: "outside" } as FileComment, rounds), "outside:o1");
});

// --- (a)–(e) -----------------------------------------------------------------------------------------------

test("(a) the Team approver pill wraps before its due date instead of cutting it off", () => {
  const t = task({ approval: approval([round({})], { status: "pending", dueOn: "2026-12-12", waitingOnMe: false }) });
  const html = render(<ApprovalTaskBanner task={t} profiles={people} memberId="cg" />);
  const pill = html.slice(html.indexOf("data-approval-pill"), html.indexOf("Approval details"));
  assert.doesNotMatch(pill, /truncate|whitespace-nowrap rounded/, "no truncation on the pill");
  assert.match(pill, /Waiting on Sam Approver <span class="whitespace-nowrap" data-approval-pill-detail="">· due Dec 12<\/span>/);
});

test("(b) the approval setup opens on Add approver, never on the × that removes the only one", () => {
  const html = render(<ApprovalSetupDialog task={task()} profiles={people} onClose={() => {}} />);
  const add = html.indexOf('aria-label="Add a team approver"');
  assert.ok(add > 0);
  assert.match(html.slice(add - 400, add + 400), /data-autofocus=""/);
  assert.equal((html.match(/data-autofocus=""/g) ?? []).length, 1);
  assert.doesNotMatch(html, /aria-label="Remove Sam Approver"[^>]*data-autofocus/);
});

test("(c) with the approver's panel open, the status line drops its Team approver tag and 'Review the files'", () => {
  const t = task({ approval: approval([round({ attachmentIds: ["a1"] })], { status: "pending", waitingOnMe: true }) });
  const html = render(<TaskReviewTab task={t} profiles={people} memberId="sam" />);
  assert.match(html, /data-review-my-decision=""/);
  assert.doesNotMatch(html, /data-review-action="review"/);
  const status = html.slice(html.indexOf('aria-label="What happens next"'), html.indexOf("data-review-main"));
  assert.doesNotMatch(status, /data-role-tag="team"/, "the panel's 'Team approver · You' is the one tag");
  // Someone without a decision still gets the tag.
  const other = render(<TaskReviewTab task={t} profiles={people} memberId="cg" />);
  const otherStatus = other.slice(other.indexOf('aria-label="What happens next"'), other.indexOf("data-review-main"));
  assert.match(otherStatus, /data-role-tag="team"/);
});

test("(d) the version timeline's lines wrap at phone width instead of cutting off", () => {
  const r = round({
    finalText: "hwo about now, with a much longer final text that needs more than one line",
    status: "changes_requested",
    requests: [request({ status: "changes_requested", decidedAt: "2026-12-01T12:00:00Z", decisionNote: `✗ ${PHOTO}: Still no` })],
  });
  const points = versionTimeline([r], [], task().attachments, (id) => nameOf(id));
  const html = renderToStaticMarkup(<VersionTimeline points={points} onOpen={() => {}} nameOf={nameOf} memberId="avi" />);
  assert.match(html, /<span class="block text-xs break-words text-zinc-500" data-version-sent="">/);
  assert.match(html, /data-version-outcome="team"[^>]*>.*?<span class="min-w-0 break-words"><span class="font-medium text-zinc-800">Sam<\/span> · Requested changes/);
  assert.doesNotMatch(html.slice(html.indexOf("data-version-timeline")), /class="[^"]*\btruncate\b/);
});

test("(e) a file chip in a comment sits right against its text (no ' : ' gap)", () => {
  const t = task({ comments: [comment({ body: `${PHOTO}: Awesome` })], commentTotal: 1 });
  const html = render(<TaskActivity task={t} profiles={people} memberId="avi" />);
  assert.match(html, /<\/a><span class="sr-only">:<\/span> Awesome/);
  assert.doesNotMatch(html, /<\/a>: Awesome/);
});
