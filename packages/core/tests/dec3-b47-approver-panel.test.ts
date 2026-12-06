// Dec 3 batch 47 (slice S2, Avi's notes 5, 6b, 8): the team approver's one decision panel — its note, its
// checks and confirm wording, the stored draft (and the move of older per-file drafts), the team pins in the
// Review tab's comments, the sender's status line, and the layer's validation of the panel's Submit.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EMPTY_DRAFT,
  addDraftPin,
  approverPanelConfirm,
  approverPanelNote,
  approverPanelProblem,
  draftPinNumber,
  draftPinsToInput,
  editDraftPin,
  parseStoredDraft,
  removeDraftPin,
  sentByViewer,
  viewerOpenRequest,
  type ApproverDraft,
  type DraftPin,
} from "@alhc/core/approver-review";
import { parseDecisionNote, roundFeedback } from "@alhc/core/approval-feedback";
import { fileComments, reviewNextStep, teamFileChip, teamPinKey, type NextStepFacts } from "@alhc/core/review-tab";
import { approvalTrack, type TrackTask } from "@alhc/core/approval-track";
import { createApiContext, type Db } from "@alhc/core/api/core/context";
import { submitApprovalReview } from "@alhc/core/api/approvals/mutations";
import { isApiError } from "@alhc/core/api/core/errors";
import type { ApprovalRound, TaskApproval } from "@alhc/core/api/task-pane/model";
import type { ReviewFile } from "@alhc/core/review-checks";

const assets: ReviewFile[] = [
  { id: "a1", name: "flyer.png", contentType: "image/png", size: 10 },
  { id: "a2", name: "poster.pdf", contentType: "application/pdf", size: 10 },
  { id: "a3", name: "intro.mp4", contentType: "video/mp4", size: 10 },
];

const pin = (over: Partial<DraftPin>): DraftPin => ({ key: "k1", attachmentId: "a1", page: null, x: 0.5, y: 0.5, time: null, body: "Bigger logo", ...over });
const draft = (over: Partial<ApproverDraft>): ApproverDraft => ({ ...EMPTY_DRAFT, ...over });

test("the note: Approve lists every file; Request changes only the pinned ones; then the message", () => {
  assert.equal(
    approverPanelNote(assets, "approved", [], "Great work"),
    "✓ flyer.png: approved\n✓ poster.pdf: approved\n✓ intro.mp4: approved\n\nGreat work",
  );
  const pins = [pin({ key: "1", body: "Bigger logo" }), pin({ key: "2", body: "Wrong\nblue" }), pin({ key: "3", attachmentId: "a3", time: 12, x: null, y: null, body: "Cut here" })];
  assert.equal(approverPanelNote(assets, "changes_requested", pins, "Thanks!"), "✗ flyer.png: Bigger logo · Wrong blue\n✗ intro.mp4: Cut here\n\nThanks!");
  assert.equal(approverPanelNote(assets, "changes_requested", [], "Please redo the colors"), "Please redo the colors", "a message only: no file lines");
  const long = approverPanelNote(assets, "changes_requested", [pin({ body: "x".repeat(1000) }), pin({ key: "2", body: "y".repeat(1000) }), pin({ key: "3", body: "z".repeat(1000) })], "");
  assert.equal(long.length, 2000);
  assert.ok(long.endsWith("…"));
});

test("long pins never push the approver's message out of the note", () => {
  const message = `Please redo it. ${"m".repeat(984)}`;
  const samefile = [pin({ body: "x".repeat(1000) }), pin({ key: "2", body: "y".repeat(1000) }), pin({ key: "3", body: "z".repeat(1000) })];
  const one = approverPanelNote(assets, "changes_requested", samefile, message);
  assert.ok(one.length <= 2000);
  assert.ok(one.endsWith(`\n\n${message}`), "the whole message is kept, last");
  assert.ok(one.startsWith("✗ flyer.png: xxx"));
  const spread = [
    pin({ body: "x".repeat(1000) }),
    pin({ key: "2", attachmentId: "a2", body: "y".repeat(1000) }),
    pin({ key: "3", attachmentId: "a3", time: 3, x: null, y: null, body: "z".repeat(1000) }),
  ];
  const three = approverPanelNote(assets, "changes_requested", spread, message);
  assert.ok(three.length <= 2000);
  assert.ok(three.endsWith(`\n\n${message}`));
  assert.match(three, /…and 2 more pins\n\n/);
  const full = approverPanelNote(assets, "changes_requested", spread, "Thanks");
  assert.ok(full.length <= 2000);
  assert.ok(full.endsWith("\n\nThanks"));
  assert.match(full, /…and 1 more pin\n\nThanks$/);
  const maxMessage = "w".repeat(1000);
  assert.ok(approverPanelNote(assets, "changes_requested", spread, maxMessage).endsWith(maxMessage));
});

test("the note reads back as the same pills and chips older rounds have", () => {
  const pins = [pin({ key: "1", body: "Bigger logo" }), pin({ key: "2", body: "Wrong blue" })];
  const note = approverPanelNote(assets, "changes_requested", pins, "See the pins");
  const parsed = parseDecisionNote(note, assets.map((a) => a.name));
  assert.deepEqual(parsed.files, [{ name: "flyer.png", approved: false, text: "Bigger logo · Wrong blue" }]);
  assert.equal(parsed.overall, "See the pins");
  const round = teamRound({
    status: "changes_requested",
    attachmentIds: ["a1", "a2"],
    requests: [request({ status: "changes_requested", decisionNote: note, decidedAt: "2026-12-03T10:00:00Z" })],
  });
  const items = roundFeedback(round, [
    { id: "a1", fileName: "flyer.png" },
    { id: "a2", fileName: "poster.pdf" },
  ]);
  assert.deepEqual(items.map((i) => [i.kind, i.fileName, i.text]), [
    ["file", "flyer.png", "Bigger logo · Wrong blue"],
    ["note", null, "See the pins"],
  ]);
  const names = () => ["flyer.png", "poster.pdf"];
  assert.equal(teamFileChip([round], { attachmentId: "a1", name: "flyer.png" }, names), "feedback");
  assert.equal(teamFileChip([round], { attachmentId: "a2", name: "poster.pdf" }, names), "feedback", "an unpinned file in a changes round");
  const approved = approverPanelNote(assets.slice(0, 2), "approved", [], "");
  const okRound = teamRound({ status: "approved", attachmentIds: ["a1", "a2"], requests: [request({ status: "approved", decisionNote: approved, decidedAt: "2026-12-03T10:00:00Z" })] });
  assert.equal(teamFileChip([okRound], { attachmentId: "a2", name: "poster.pdf" }, names), "approved");
});

test("what stops Submit, and the confirm's words", () => {
  assert.equal(approverPanelProblem([], draft({ choice: "approved" })), "The files of this review aren’t available any more.");
  assert.equal(approverPanelProblem(assets, draft({})), "Choose Approve or Request changes.");
  assert.equal(approverPanelProblem(assets, draft({ choice: "changes_requested" })), "Say what needs to change, or pin a comment on a file.");
  assert.equal(approverPanelProblem(assets, draft({ choice: "changes_requested", message: "Fix it" })), null);
  assert.equal(approverPanelProblem(assets, draft({ choice: "changes_requested", pins: [pin({})] })), null);
  assert.equal(approverPanelProblem(assets, draft({ choice: "approved", pins: [pin({}), pin({ key: "2", body: "  " })] })), "Pin 2 has no comment yet. Write one, or remove the pin.");
  assert.equal(approverPanelProblem(assets, draft({ choice: "approved" })), null);

  assert.equal(approverPanelConfirm(assets, draft({ choice: "approved" })).title, "Approve all 3 files?");
  assert.equal(approverPanelConfirm(assets.slice(0, 1), draft({ choice: "approved" })).title, "Approve this file?");
  assert.match(approverPanelConfirm(assets, draft({ choice: "approved", pins: [pin({})] })).message, /Your 1 comment goes with it as notes\./);
  const changes = approverPanelConfirm(assets, draft({ choice: "changes_requested", message: "x", pins: [pin({}), pin({ key: "2" }), pin({ key: "3", attachmentId: "a2" })] }));
  assert.equal(changes.title, "Request changes?");
  assert.equal(changes.message, "It goes back to the assignee with 3 comments on 2 files and a message.");
  assert.equal(changes.confirmLabel, "Request changes");
  assert.equal(approverPanelConfirm(assets, draft({ choice: "changes_requested", message: "x" })).message, "It goes back to the assignee with your message.");
});

test("pins: the first one picks Request changes; numbers follow the order they're saved in", () => {
  let d = addDraftPin(EMPTY_DRAFT, pin({ key: "p1" }));
  assert.equal(d.choice, "changes_requested");
  d = addDraftPin({ ...d, choice: "approved" }, pin({ key: "p2", attachmentId: "a2" }));
  assert.equal(d.choice, "approved", "a choice already made stays");
  d = editDraftPin(d, "p2", "Typo on page 2");
  assert.equal(draftPinNumber(d, "p2"), 2);
  d = removeDraftPin(d, "p1");
  assert.equal(draftPinNumber(d, "p2"), 1);
  assert.deepEqual(draftPinsToInput([pin({ body: "  Bigger logo  " })]), [{ attachmentId: "a1", page: null, x: 0.5, y: 0.5, time: null, body: "Bigger logo" }]);
});

test("the stored draft: v2 round-trips, older per-file drafts move into the message, junk is empty", () => {
  const stored: ApproverDraft = { v: 2, choice: "changes_requested", message: "Hi", pins: [pin({}), pin({ key: "gone", attachmentId: "zz" }), pin({ key: "bad", x: 0.5, y: null })] };
  const back = parseStoredDraft(JSON.stringify(stored), assets);
  assert.equal(back.choice, "changes_requested");
  assert.deepEqual(back.pins.map((p) => p.key), ["k1"], "pins on files not in the round, or half a point, are dropped");
  const old = JSON.stringify({ files: { a1: { approved: true, note: "" }, a2: { approved: false, note: "Page 2 typo" } }, overall: "Nearly there" });
  assert.deepEqual(parseStoredDraft(old, assets), { v: 2, choice: null, message: "Nearly there\nposter.pdf: Page 2 typo", pins: [] });
  assert.deepEqual(parseStoredDraft("{not json", assets), EMPTY_DRAFT);
  assert.deepEqual(parseStoredDraft(null, assets), EMPTY_DRAFT);
});

test("note 6b: the round's sender has no open request and sees that they sent it", () => {
  const round = { status: "pending", sentBy: "cg", requests: [{ approverId: "cg", status: "pending" }, { approverId: "dana", status: "pending" }] };
  assert.equal(viewerOpenRequest(round, "cg"), null);
  assert.deepEqual(viewerOpenRequest(round, "dana"), { approverId: "dana", status: "pending" });
  assert.equal(viewerOpenRequest({ ...round, status: "approved" }, "dana"), null);
  assert.equal(sentByViewer(round, "cg"), true);
  assert.equal(sentByViewer(round, "dana"), false);
  assert.equal(sentByViewer({ ...round, status: "changes_requested" }, "cg"), false);

  const track = approvalTrack(approvalTask([teamRound({})]), { nameOf });
  assert.ok(track);
  const mine = reviewNextStep(track, facts({ sentByMe: true }));
  assert.match(mine.text, /^You sent round 1\. Waiting on Dana/);
  assert.equal(mine.action, null);
  assert.doesNotMatch(reviewNextStep(track, facts()).text, /You sent/);
});

test("team pins are their own rows with their place on the file; the joined note line isn't repeated", () => {
  const note = "✗ flyer.png: Bigger logo · Wrong blue\n\nSee the pins";
  const round = teamRound({
    status: "changes_requested",
    attachmentIds: ["a1"],
    requests: [
      request({ id: "q1", approverId: "dana", status: "changes_requested", decisionNote: note, decidedAt: "2026-12-03T10:00:00Z" }),
      request({ id: "q2", approverId: "avi", status: "changes_requested", decisionNote: "✗ flyer.png: Too dark", decidedAt: "2026-12-03T11:00:00Z" }),
    ],
  });
  const teamPins = [
    { id: "p1", requestId: "q1", attachmentId: "a1", authorId: "dana", number: 1, page: null, x: 0.2, y: 0.3, time: null, body: "Bigger logo" },
    { id: "p2", requestId: "q1", attachmentId: "a1", authorId: "dana", number: 2, page: null, x: 0.6, y: 0.1, time: null, body: "Wrong blue" },
  ];
  const rows = fileComments({ attachmentId: "a1", name: "flyer.png" }, [round], [], { nameOf, roundFileNames: () => ["flyer.png"], teamPins });
  assert.deepEqual(rows.map((r) => [r.key, r.text, r.pin?.x ?? null]), [
    [teamPinKey("p1"), "Bigger logo", 0.2],
    [teamPinKey("p2"), "Wrong blue", 0.6],
    // Review fix (F6): the approver's round message shows too (once, after their pins).
    ["teamnote:q1", "See the pins", null],
    ["team:q2", "Too dark", null],
  ]);
  assert.equal(rows[0].role, "team");
  assert.equal(rows[0].round, 1);
  assert.equal(teamPinKey("p1"), "teampin:p1");
});

test("the layer checks the panel's Submit before calling the database", async () => {
  const calls: { fn: string; args: unknown }[] = [];
  const db = { rpc: async (fn: string, args: unknown) => (calls.push({ fn, args }), { data: null, error: null }) } as unknown as Db;
  const ctx = createApiContext(db);
  const id = "11111111-1111-4111-8111-111111111111";
  const file = "22222222-2222-4222-8222-222222222222";
  const refused = async (input: Parameters<typeof submitApprovalReview>[2], approval = id) => {
    await assert.rejects(submitApprovalReview(ctx, approval, input), (e: unknown) => isApiError(e) && e.code === "invalid");
  };
  await refused({ decision: "approved" }, "not-a-uuid");
  await refused({ decision: "maybe" as never });
  await refused({ decision: "changes_requested", pins: Array.from({ length: 51 }, () => ({ attachmentId: file, page: null, x: 0.5, y: 0.5, time: null, body: "x" })) });
  await refused({ decision: "changes_requested", pins: [{ attachmentId: file, page: null, x: 0.5, y: 0.5, time: null, body: "x".repeat(1001) }] });
  await refused({ decision: "changes_requested", pins: [{ attachmentId: file, page: null, x: 1.5, y: 0.5, time: null, body: "Off" }] });
  await refused({ decision: "changes_requested", pins: [{ attachmentId: file, page: null, x: 0.5, y: null, time: null, body: "Half" }] });
  await refused({ decision: "rejected", pins: [{ attachmentId: file, page: null, x: 0.5, y: 0.5, time: null, body: "x" }] });
  await refused({ decision: "changes_requested", pins: [{ attachmentId: "nope", page: null, x: 0.5, y: 0.5, time: null, body: "x" }] });
  assert.equal(calls.length, 0, "nothing reached the database");
  await submitApprovalReview(ctx, id, { decision: "changes_requested", note: "  Fix  ", pins: [{ attachmentId: file, page: 2, x: 0.5, y: 0.25, time: null, body: " Typo " }] });
  assert.deepEqual(calls, [
    {
      fn: "submit_approval_review",
      args: { target_approval: id, decision: "changes_requested", decision_note: "Fix", pins: [{ attachment_id: file, page: 2, x: 0.5, y: 0.25, time_seconds: null, body: "Typo" }] },
    },
  ]);
});

// --- fixtures --------------------------------------------------------------------------------------------

const names: Record<string, string> = { avi: "Avi Weinreb", dana: "Dana Lee", cg: "CA Green" };
function nameOf(id: string) {
  return names[id] ?? "Someone";
}

function facts(over: Partial<NextStepFacts> = {}): NextStepFacts {
  return { myDecision: false, canSendOutside: false, canActOnApproval: false, canChangeApprovers: false, paused: false, teamDeciders: [], assigneeName: "Avi", fileCount: 1, ...over };
}

function request(over: Partial<TaskApproval>): TaskApproval {
  return {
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
  };
}

function teamRound(over: Partial<ApprovalRound>): ApprovalRound {
  return {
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
    sentBy: "cg",
    sentAt: "2026-11-20T10:00:00Z",
    decidedBy: null,
    decidedAt: null,
    acknowledgedAt: null,
    withdrawnAt: null,
    requests: [request({})],
    ...over,
  };
}

function approvalTask(rounds: ApprovalRound[]): TrackTask {
  return {
    kind: "approval",
    completedAt: null,
    assigneeId: "cg",
    approval: { approverIds: ["dana"], mode: "any", dueOn: "2026-12-03", status: !rounds[0] || rounds[0].status === "withdrawn" ? "not_sent" : rounds[0].status, paused: false, waitingOnMe: false, rounds },
    externalReview: null,
  };
}

test("review round 2 (Opus N2): the '…and N more pins' line is never read as a file's text or the note", () => {
  const withFile = parseDecisionNote("✗ flyer.png: Bigger logo…\n…and 2 more pins\n\nThanks", ["flyer.png"]);
  assert.deepEqual(withFile.files, [{ name: "flyer.png", approved: false, text: "Bigger logo…" }]);
  assert.equal(withFile.overall, "Thanks");
  const alone = parseDecisionNote("…and 3 more pins\n\nSee the message", ["flyer.png"]);
  assert.deepEqual(alone.files, []);
  assert.equal(alone.overall, "See the message");
  const spread = [
    pin({ body: "x".repeat(1000) }),
    pin({ key: "2", attachmentId: "a2", body: "y".repeat(1000) }),
    pin({ key: "3", attachmentId: "a3", time: 3, x: null, y: null, body: "z".repeat(1000) }),
  ];
  const note = approverPanelNote(assets, "changes_requested", spread, "Thanks");
  const parsed = parseDecisionNote(note, assets.map((a) => a.name));
  assert.equal(parsed.overall, "Thanks");
  assert.ok(parsed.files.every((f) => !/more pin/.test(f.text)));
});
