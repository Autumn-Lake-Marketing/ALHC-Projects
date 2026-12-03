// Nov 29 batch 46: the Review tab cleanup's pure rules (packages/core/src/review-tab.ts): the one status
// line (reviewNextStep), real file names instead of storage hashes, feedback first, and the pin ↔ comment
// highlight pairing.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  feedbackFirst,
  fileComments,
  outsidePinKey,
  pinnedCommentKeys,
  reviewFileLabel,
  reviewNextStep,
  toggleHighlight,
  type FileComment,
  type NextStepFacts,
} from "@alhc/core/review-tab";
import { approvalTrack, type TrackTask } from "@alhc/core/approval-track";
import type { ApprovalRound, ExternalReviewRound, TaskApproval } from "@alhc/core/api/task-pane/model";
import type { TaskReviewRound } from "@alhc/core/review-checks";

const names: Record<string, string> = { avi: "Avi Weinreb", dana: "Dana Lee", cg: "CA Green" };
const nameOf = (id: string) => names[id] ?? "Someone";

const facts = (over: Partial<NextStepFacts> = {}): NextStepFacts => ({
  myDecision: false,
  canSendOutside: false,
  canActOnApproval: false,
  canChangeApprovers: false,
  paused: false,
  teamDeciders: [],
  assigneeName: "Avi",
  fileCount: 1,
  ...over,
});

const check = (over: Partial<ExternalReviewRound>): ExternalReviewRound => ({
  id: "o1",
  round: 1,
  status: "pending",
  recipientEmail: "tester@client.com",
  recipientName: "Tester",
  createdAt: "2026-11-23T10:00:00Z",
  decidedAt: null,
  nudgedAt: null,
  ...over,
});

const request = (over: Partial<TaskApproval>): TaskApproval => ({
  id: "q1",
  subtaskId: null,
  approverId: "dana",
  requestedBy: "avi",
  ruleName: null,
  note: null,
  status: "pending",
  decidedAt: null,
  decisionNote: null,
  createdAt: "2026-11-20T10:00:00Z",
  ...over,
});

const teamRound = (over: Partial<ApprovalRound>): ApprovalRound => ({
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
  dueOn: "2026-12-03",
  sentBy: "avi",
  sentAt: "2026-11-20T10:00:00Z",
  decidedBy: null,
  decidedAt: null,
  acknowledgedAt: null,
  withdrawnAt: null,
  requests: [request({})],
  ...over,
});

// An outside-only review on a plain task (the screenshots: docs/design/review-tab/).
const outsideTask = (c: ExternalReviewRound): TrackTask => ({
  kind: "task",
  completedAt: null,
  assigneeId: "avi",
  approval: null,
  externalReview: { reviewer: { email: c.recipientEmail, name: c.recipientName, source: "latest" }, saved: null, latest: c },
});

const approvalTask = (rounds: ApprovalRound[], over: Partial<TrackTask> = {}): TrackTask => ({
  kind: "approval",
  completedAt: null,
  assigneeId: "avi",
  approval: { approverIds: ["dana"], mode: "any", dueOn: "2026-12-03", status: rounds[0] ? (rounds[0].status === "withdrawn" ? "not_sent" : rounds[0].status) : "not_sent", paused: false, waitingOnMe: false, rounds },
  externalReview: null,
  ...over,
});

const trackOf = (task: TrackTask) => {
  const t = approvalTrack(task, { nameOf });
  assert.ok(t);
  return t;
};

test("the screenshot's state: the outside reviewer asked for changes, one line and one button", () => {
  const track = trackOf(outsideTask(check({ status: "changes_requested", decidedAt: "2026-11-24T10:00:00Z" })));
  const next = reviewNextStep(track, facts({ canSendOutside: true }));
  assert.equal(next.role, "outside");
  assert.equal(next.tone, "amber");
  assert.equal(next.text, "Tester asked for changes. Upload a new version and send round 2.");
  assert.deepEqual(next.action, { kind: "send_outside", label: "Upload new version" });
  // Someone who can't send it learns who acts next, and gets no button.
  const viewer = reviewNextStep(track, facts());
  assert.equal(viewer.text, "Tester asked for changes. Avi uploads a new version next.");
  assert.equal(viewer.action, null);
});

test("outside: waiting on the reviewer, a failed email, approved", () => {
  assert.equal(reviewNextStep(trackOf(outsideTask(check({}))), facts()).text, "Waiting on Tester to review.");
  const failed = reviewNextStep(trackOf(outsideTask(check({ emailStatus: "failed" }))), facts({ canSendOutside: true }));
  assert.equal(failed.tone, "red");
  assert.deepEqual(failed.action, { kind: "open_block", role: "outside", label: "Retry email" });
  const done = reviewNextStep(trackOf(outsideTask(check({ status: "approved", decidedAt: "2026-11-25T10:00:00Z" }))), facts());
  assert.equal(done.role, "done");
  assert.equal(done.tone, "green");
  assert.equal(done.text, "Approved. Nothing left to review.", "one reviewer, not \"everyone\"");
  assert.equal(done.action, null);
});

test("team: the approver's turn, someone else waits, changes go back with the next step", () => {
  const pending = trackOf(approvalTask([teamRound({})]));
  const mine = reviewNextStep(pending, facts({ myDecision: true, fileCount: 2 }));
  assert.equal(mine.text, "Your turn: review 2 files and approve or ask for changes.");
  assert.equal(mine.action?.kind, "review");
  // A round with only text: decide in the Team approver block, never "review the files".
  const textOnly = reviewNextStep(pending, facts({ myDecision: true, fileCount: 0 }));
  assert.equal(textOnly.text, "Your turn: approve or ask for changes.");
  // It opens the Team approver block with all three choices (nothing picked for them).
  assert.deepEqual(textOnly.action, { kind: "open_block", role: "team", label: "Decide" });
  assert.equal(reviewNextStep(pending, facts()).text, "Waiting on Dana to approve.");

  const changes = trackOf(approvalTask([teamRound({ status: "changes_requested", requests: [request({ status: "changes_requested" })] })]));
  const paused = reviewNextStep(changes, facts({ canActOnApproval: true, paused: true, teamDeciders: ["Dana"] }));
  // Dec 3 batch 47 (note 11): an old "paused" task gets the same next step: upload and send again.
  assert.equal(paused.text, "Dana asked for changes. Upload a new version and send round 2.");
  assert.deepEqual(paused.action, { kind: "team_send", label: "Upload new version" });
  const ready = reviewNextStep(changes, facts({ canActOnApproval: true, teamDeciders: ["Dana"] }));
  assert.deepEqual(ready.action, { kind: "team_send", label: "Upload new version" });
  assert.match(ready.text, /send round 2\.$/);
  const rejected = trackOf(approvalTask([teamRound({ status: "rejected", requests: [request({ status: "rejected" })] })]));
  assert.equal(reviewNextStep(rejected, facts({ teamDeciders: ["Dana"] })).tone, "red");
});

test("team then outside (sequential) and both at once (parallel)", () => {
  const reviewer = { email: "tester@client.com", name: "Tester", source: "task" as const };
  const locked = trackOf(approvalTask([teamRound({})], { externalReview: { reviewer, saved: reviewer, plan: { order: "sequential", dueOn: null }, latest: null } }));
  assert.equal(reviewNextStep(locked, facts()).text, "Waiting on Dana to approve. Tester gets it after that.");

  const approved = teamRound({ status: "approved", decidedAt: "2026-11-21T10:00:00Z", requests: [request({ status: "approved" })] });
  const toSend = trackOf(approvalTask([approved], { externalReview: { reviewer, saved: reviewer, plan: { order: "sequential", dueOn: null }, latest: null } }));
  assert.deepEqual(reviewNextStep(toSend, facts({ canSendOutside: true })).action, { kind: "send_outside", label: "Send to Tester" });
  assert.equal(reviewNextStep(toSend, facts()).text, "The team approved. It goes to Tester next.");

  const both = trackOf(
    approvalTask([teamRound({})], {
      externalReview: { reviewer, saved: reviewer, plan: { order: "parallel", dueOn: null }, latest: check({ createdAt: "2026-11-20T10:05:00Z" }) },
    }),
  );
  assert.equal(reviewNextStep(both, facts()).text, "Waiting on Dana and Tester to review.");

  // Parallel, the outside review skipped when the round went out: whoever may send it gets Send.
  const skipped = trackOf(approvalTask([teamRound({})], { externalReview: { reviewer, saved: reviewer, plan: { order: "parallel", dueOn: null }, latest: null } }));
  const send = reviewNextStep(skipped, facts({ canSendOutside: true }));
  assert.deepEqual(send.action, { kind: "send_outside", label: "Send to Tester" });
  assert.equal(send.role, "outside");
  assert.equal(reviewNextStep(skipped, facts()).text, "Waiting on Dana to approve.");
  // Parallel, the outside email failed while the team reviews: the failure shows (to the approver too).
  const failed = trackOf(
    approvalTask([teamRound({})], {
      externalReview: { reviewer, saved: reviewer, plan: { order: "parallel", dueOn: null }, latest: check({ createdAt: "2026-11-20T10:05:00Z", emailStatus: "failed" }) },
    }),
  );
  assert.deepEqual(reviewNextStep(failed, facts({ canSendOutside: true })).action, { kind: "open_block", role: "outside", label: "Retry email" });
  assert.equal(reviewNextStep(failed, facts({ myDecision: true, fileCount: 1 })).tone, "red");

  // Parallel, only the outside review withdrawn while the team round is open: Send it again.
  const outsideWithdrawn = trackOf(
    approvalTask([teamRound({})], {
      externalReview: { reviewer, saved: reviewer, plan: { order: "parallel", dueOn: null }, latest: check({ status: "cancelled", createdAt: "2026-11-20T10:05:00Z" }) },
    }),
  );
  const resend = reviewNextStep(outsideWithdrawn, facts({ canSendOutside: true }));
  assert.deepEqual(resend.action, { kind: "send_outside", label: "Send to Tester" });
  assert.equal(resend.text, "Withdrawn. Send it to Tester to review.");
  assert.equal(reviewNextStep(outsideWithdrawn, facts()).text, "Waiting on Dana to approve.");

  // Team approved, then the outside round was withdrawn: send it again, not "nothing to review".
  const withdrawnOutside = trackOf(
    approvalTask([approved], {
      externalReview: {
        reviewer,
        saved: reviewer,
        plan: { order: "sequential", dueOn: null },
        latest: check({ status: "cancelled", createdAt: "2026-11-21T11:00:00Z" }),
      },
    }),
  );
  assert.deepEqual(reviewNextStep(withdrawnOutside, facts({ canSendOutside: true })).action, { kind: "send_outside", label: "Send to Tester" });

  // Outside changes on an approval task: the next round goes out from the Team approver block.
  const outsideChanges = trackOf(
    approvalTask([teamRound({ status: "withdrawn", closedReason: "outside_changes", requests: [request({ status: "cancelled" })] })], {
      externalReview: {
        reviewer,
        saved: reviewer,
        plan: { order: "parallel", dueOn: null },
        latest: check({ status: "changes_requested", createdAt: "2026-11-20T10:05:00Z", decidedAt: "2026-11-22T10:00:00Z" }),
      },
    }),
  );
  assert.deepEqual(reviewNextStep(outsideChanges, facts({ canActOnApproval: true })).action, { kind: "team_send", label: "Upload new version" });
});

test("not sent yet, withdrawn, and the setup isn't finished", () => {
  assert.deepEqual(reviewNextStep(trackOf(approvalTask([])), facts({ canActOnApproval: true })).action, { kind: "team_send", label: "Send for approval" });
  // A withdrawn round doesn't read "not sent yet".
  const withdrawn = trackOf(approvalTask([teamRound({ status: "withdrawn", withdrawnAt: "2026-11-21T10:00:00Z", requests: [request({ status: "cancelled" })] })]));
  const again = reviewNextStep(withdrawn, facts({ canActOnApproval: true }));
  assert.equal(again.text, "Round 1 was withdrawn. Send it again when it’s ready.");
  assert.deepEqual(again.action, { kind: "team_send", label: "Send round 2" });
  // Only someone who may choose the approvers gets Finish setup (an assignee who is a Commenter doesn't).
  const noApprovers = trackOf({ ...approvalTask([]), approval: { approverIds: [], mode: "any", dueOn: null, status: "not_sent", paused: false, waitingOnMe: false, rounds: [] } });
  assert.deepEqual(reviewNextStep(noApprovers, facts({ canActOnApproval: true, canChangeApprovers: true })).action, { kind: "team_setup", label: "Finish setup" });
  const commenter = reviewNextStep(noApprovers, facts({ canActOnApproval: true }));
  assert.equal(commenter.action, null);
  assert.equal(commenter.text, "Nobody approves this yet. Ask an Editor to choose the approvers.");
});

test("the real file name, never the storage hash", () => {
  // The screenshot's file: a bare hash. Shown by kind and position, the stored name kept for the tooltip.
  assert.deepEqual(reviewFileLabel("10dd4d1d892e0cdb4f7a91c2e3b5d6f0.png", 0, "image/png"), {
    label: "Image 1 · PNG",
    stored: "10dd4d1d892e0cdb4f7a91c2e3b5d6f0.png",
  });
  assert.equal(reviewFileLabel("3f2a1b7c-1d2e-4f5a-8b9c-0d1e2f3a4b5c.pdf", 1).label, "PDF 2");
  // A storage "<uuid>-" prefix comes off.
  assert.deepEqual(reviewFileLabel("3f2a1b7c-1d2e-4f5a-8b9c-0d1e2f3a4b5c-GNA week.png", 0), { label: "GNA week.png", stored: "3f2a1b7c-1d2e-4f5a-8b9c-0d1e2f3a4b5c-GNA week.png" });
  // Real names stay as they are (short hex-looking words included).
  assert.deepEqual(reviewFileLabel("holiday-flyer-v2.png", 0), { label: "holiday-flyer-v2.png", stored: null });
  assert.equal(reviewFileLabel("cafe.jpg", 0).label, "cafe.jpg");
  assert.equal(reviewFileLabel("deadbeef.mov", 2).label, "deadbeef.mov");
  assert.equal(reviewFileLabel("0123456789abcdef", 0).label, "File 1");
  // Digits-only names (phone timestamps, invoice numbers) are real names.
  assert.deepEqual(reviewFileLabel("20261129143012.jpg", 0), { label: "20261129143012.jpg", stored: null });
  assert.equal(reviewFileLabel("123456789012.pdf", 0).label, "123456789012.pdf");
});

test("reviewer feedback first, newest round on top; teammates' comments after; numbers kept", () => {
  const c = (key: string, role: FileComment["role"], round: number | null, number: number): FileComment => ({
    key,
    role,
    round,
    number,
    authorId: null,
    authorName: "x",
    text: key,
    pin: null,
  });
  const ordered = feedbackFirst([c("t1", "team", 1, 1), c("o1", "outside", 1, 1), c("o2", "outside", 2, 1), c("o2b", "outside", 2, 2), c("m1", "comment", null, 1)]);
  assert.deepEqual(
    ordered.map((x) => x.key),
    ["o2", "o2b", "t1", "o1", "m1"],
  );
  assert.deepEqual(
    ordered.map((x) => x.number),
    [1, 2, 1, 1, 1],
  );
});

test("a pin and its comment share one key, and light up together", () => {
  const round: TaskReviewRound = {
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
    assets: [{ id: "as1", attachmentId: "a1", name: "flyer.png", contentType: "image/png", size: 1 }],
    pins: [
      { number: 1, assetId: "as1", page: null, x: 0.2, y: 0.3, time: null, body: "Make the scrubs AL scrubs" },
      { number: 2, assetId: "other", page: null, x: 0.5, y: 0.5, time: null, body: "Another file" },
    ],
    files: [],
  };
  const comments = fileComments({ attachmentId: "a1", name: "flyer.png" }, [], [round], { nameOf, roundFileNames: () => [] });
  assert.equal(comments.length, 1);
  assert.equal(comments[0].key, outsidePinKey("o1", 1));
  const pinned = pinnedCommentKeys(comments, [outsidePinKey("o1", 1)]);
  assert.ok(pinned.has(comments[0].key));
  assert.equal(pinnedCommentKeys(comments, []).size, 0);

  // Clicking a pin highlights its comment; clicking the comment highlights the pin; again = let go.
  const fromPin = toggleHighlight(null, comments[0].key, "pin");
  assert.deepEqual(fromPin, { key: "outside:o1:1", from: "pin" });
  assert.deepEqual(toggleHighlight(null, "outside:o1:1", "comment"), { key: "outside:o1:1", from: "comment" });
  assert.equal(toggleHighlight(fromPin, "outside:o1:1", "comment"), null);
  assert.deepEqual(toggleHighlight(fromPin, "outside:o1:2", "pin"), { key: "outside:o1:2", from: "pin" });
});
