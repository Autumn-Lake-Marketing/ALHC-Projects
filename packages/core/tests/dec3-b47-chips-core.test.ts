// Batch 47 (S3: notes 6a, 9, 10): file chips that open the Review tab and the version timeline — the pure
// parts (review-tab.ts, version-timeline.ts, title-assets.ts, feedback-subtask.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fileCommentTarget,
  latestRoundKey,
  mergeReviewRounds,
  outsideFeedbackLines,
  parseRoundKey,
  reviewTabFiles,
  reviewTabFilesFor,
  toggleHighlight,
} from "@alhc/core/review-tab";
import { versionOutcomeWord, versionTimeline } from "@alhc/core/version-timeline";
import { assetRefLine, parseAssetRefs, titleAssetsFor } from "@alhc/core/title-assets";
import { feedbackSubtaskNotes } from "@alhc/core/feedback-subtask";
import type { ApprovalRound, TaskApproval, TaskAttachment } from "@alhc/core/api/task-pane/model";
import type { TaskReviewRound } from "@alhc/core/review-checks";

const att = (id: string, fileName: string, contentType = "image/png"): TaskAttachment => ({
  id,
  fileName,
  contentType,
  sizeBytes: 100,
  uploadedBy: "u",
  createdAt: "2026-12-01T00:00:00Z",
});

const attachments = [att("a1", "flyer.png"), att("a2", "print.pdf", "application/pdf"), att("a3", "flyer v2.png")];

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
  createdAt: "2026-12-05T10:00:00Z",
  ...over,
});

const teamRound = (over: Partial<ApprovalRound>): ApprovalRound => ({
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
  sentAt: "2026-12-05T10:00:00Z",
  decidedBy: null,
  decidedAt: null,
  acknowledgedAt: null,
  withdrawnAt: null,
  requests: [request({})],
  ...over,
});

const outsideRound = (over: Partial<TaskReviewRound>): TaskReviewRound => ({
  id: "o1",
  round: 1,
  status: "pending",
  recipientEmail: "sarah.k@glenoaks-al.com",
  recipientName: "Sarah K.",
  message: null,
  senderId: "avi",
  createdAt: "2026-12-06T10:00:00Z",
  expiresAt: "2027-01-05T10:00:00Z",
  decidedAt: null,
  decisionNote: null,
  lastViewedAt: null,
  draftSavedAt: null,
  assets: [{ id: "x1", attachmentId: "a1", name: "flyer.png", contentType: "image/png", size: 100 }],
  pins: [],
  files: [],
  ...over,
});

const names: Record<string, string> = { sam: "Sam Approver", lee: "Lee Second", cg: "CG" };
const nameOf = (id: string) => names[id] ?? "Someone";

// --- 6a: "<file name>: …" comments ----------------------------------------------------------------------

test("fileCommentTarget finds the file a Review-tab comment is about", () => {
  const photo = { id: "p", name: "Photo May 06 2026, 5 41 56 PM.jpg" };
  const hit = fileCommentTarget("Photo May 06 2026, 5 41 56 PM.jpg: Awesome this is so great", [photo]);
  assert.deepEqual(hit, { file: photo, rest: "Awesome this is so great" });
  // The longest name wins.
  const short = { id: "s", name: "a.jpg" };
  const long = { id: "l", name: "big a.jpg" };
  assert.equal(fileCommentTarget("big a.jpg: hi", [short, long])?.file.id, "l");
  // Equal names: the first (the latest round's) wins.
  assert.equal(fileCommentTarget("flyer.png: hi", [{ id: "new", name: "flyer.png" }, { id: "old", name: "flyer.png" }])?.file.id, "new");
  // Names under 3 characters never match; no match = null; the prefix alone leaves "".
  assert.equal(fileCommentTarget("ab: hi", [{ id: "x", name: "ab" }]), null);
  assert.equal(fileCommentTarget("Just a comment", [photo]), null);
  assert.equal(fileCommentTarget("flyer.png: ", [{ id: "f", name: "flyer.png" }])?.rest, "");
  assert.equal(fileCommentTarget("", [photo]), null);
});

test("outsideFeedbackLines reads review_check_decide's Feedback lines", () => {
  const body = [
    "Requested changes (review v2)",
    "",
    "Overall: almost there",
    "",
    "Feedback:",
    "1. flyer.png: Bigger logo",
    "2. print.pdf, page 2: Typo here",
    "3. promo: final.mp4 at 0:12: Cut this",
    "and the music",
    "",
    "Files sent back: notes.txt",
  ].join("\n");
  const lines = outsideFeedbackLines(body, ["flyer.png", "print.pdf", "promo: final.mp4"]);
  assert.deepEqual(lines, [
    { number: 1, fileName: "flyer.png", where: "", text: "Bigger logo" },
    { number: 2, fileName: "print.pdf", where: "page 2", text: "Typo here" },
    { number: 3, fileName: "promo: final.mp4", where: "at 0:12", text: "Cut this\nand the music" },
  ]);
  // Without the round's names, the name runs to the first ": ".
  assert.equal(outsideFeedbackLines(body)[1].fileName, "print.pdf");
  assert.deepEqual(outsideFeedbackLines("Approved (review v1)"), []);
});

// --- Rounds by key ----------------------------------------------------------------------------------------

test("reviewTabFilesFor shows one round by its key; latestRoundKey names the default", () => {
  const newer = teamRound({ id: "r2", number: 2, attachmentIds: ["a3"], sentAt: "2026-12-07T10:00:00Z" });
  const older = teamRound({ id: "r1", number: 1, attachmentIds: ["a1", "gone"] });
  const outside = outsideRound({});
  const team = [newer, older];
  assert.deepEqual(reviewTabFilesFor(null, team, [outside], attachments), reviewTabFiles(team, [outside], attachments));
  assert.equal(latestRoundKey(team, [outside], attachments), "team:r2");
  const old = reviewTabFilesFor("team:r1", team, [outside], attachments);
  assert.deepEqual(
    old.map((f) => [f.attachmentId, f.outsideAssetId]),
    [["a1", "x1"]],
    "the older round's files (a removed one left out), linked to the outside asset",
  );
  const outsideFiles = reviewTabFilesFor("outside:o1", team, [outside], attachments);
  assert.deepEqual(outsideFiles.map((f) => [f.attachmentId, f.outsideRoundId]), [["a1", "o1"]]);
  assert.deepEqual(reviewTabFilesFor("team:nope", team, [outside], attachments), reviewTabFiles(team, [outside], attachments));
  assert.equal(latestRoundKey([], [outside], attachments), "outside:o1");
  assert.equal(latestRoundKey([], [], attachments), null);
  assert.deepEqual(parseRoundKey("outside:o1"), { role: "outside", id: "o1" });
  assert.equal(parseRoundKey("junk"), null);
});

test("a highlight can arrive from a link", () => {
  assert.deepEqual(toggleHighlight(null, "comment:c1", "link"), { key: "comment:c1", from: "link" });
  assert.equal(toggleHighlight({ key: "comment:c1", from: "link" }, "comment:c1", "comment"), null);
});

// --- 10: the version timeline -----------------------------------------------------------------------------

test("versionTimeline: one point per round, newest first; versions follow the files", () => {
  const r1 = teamRound({
    id: "r1",
    number: 1,
    status: "changes_requested",
    attachmentIds: ["a1"],
    sentAt: "2026-12-01T10:00:00Z",
    requests: [request({ id: "q1", status: "changes_requested", decidedAt: "2026-12-01T12:00:00Z", decisionNote: "✗ flyer.png: Make it better" })],
  });
  const r2 = teamRound({
    id: "r2",
    number: 2,
    status: "changes_requested",
    attachmentIds: ["a1"],
    sentAt: "2026-12-02T10:00:00Z",
    finalText: "hwo about now",
    acknowledgedAt: "2026-12-02T13:00:00Z",
    requests: [request({ id: "q2", status: "changes_requested", decisionNote: "✗ flyer.png: Still no\n\nAlso the color" })],
  });
  const r3 = teamRound({ id: "r3", number: 3, status: "pending", attachmentIds: ["a3"], sentAt: "2026-12-03T10:00:00Z", requests: [request({ id: "q3" })] });
  const points = versionTimeline([r3, r2, r1], [], attachments, nameOf);
  assert.deepEqual(
    points.map((p) => [p.key, p.round, p.version, p.current, p.open]),
    [
      ["team:r3", 3, 2, true, true],
      ["team:r2", 2, 1, false, false],
      ["team:r1", 1, 1, false, false],
    ],
  );
  assert.equal(points[1].finalText, "hwo about now");
  assert.equal(points[1].acknowledgedAt, "2026-12-02T13:00:00Z");
  assert.equal(points[1].outcomes[0].feedbackCount, 2, "one file note and the overall note");
  assert.equal(points[0].status, "Waiting on Sam");
  assert.equal(points[0].tone, "blue");
  // The statuses read exactly as the merged rounds'.
  const merged = mergeReviewRounds([r3, r2, r1], [], nameOf);
  assert.deepEqual(points.map((p) => p.status), merged.map((m) => m.status));
});

test("versionTimeline: an outside round joins the team round it reviewed; outside-only tasks get their own points", () => {
  const r1 = teamRound({ id: "r1", status: "approved", attachmentIds: ["a1"], sentAt: "2026-12-05T10:00:00Z", requests: [request({ status: "approved" })] });
  const o1 = outsideRound({
    id: "o1",
    status: "changes_requested",
    createdAt: "2026-12-06T10:00:00Z",
    pins: [{ number: 1, assetId: "x1", page: null, x: 0.5, y: 0.5, time: null, body: "Bigger" }],
  });
  const [point] = versionTimeline([r1], [o1], attachments, nameOf);
  assert.equal(point.key, "team:r1");
  assert.deepEqual(
    point.outcomes.map((o) => [o.role, o.status, o.name, o.feedbackCount]),
    [
      ["team", "approved", "", 0],
      ["outside", "changes_requested", "Sarah", 1],
    ],
  );

  const alone = versionTimeline(
    [],
    [outsideRound({ id: "o2", round: 2, createdAt: "2026-12-08T10:00:00Z", status: "pending", message: "Second try" }), outsideRound({ id: "o1", status: "cancelled" })],
    attachments,
    nameOf,
  );
  assert.deepEqual(alone.map((p) => [p.key, p.role, p.round, p.version, p.tone]), [
    ["outside:o2", "outside", 2, 1, "amber"],
    ["outside:o1", "outside", 1, 1, "grey"],
  ]);
  assert.equal(alone[0].finalText, "Second try");
  assert.equal(alone[1].outcomes[0].status, "withdrawn");
});

test("versionTimeline: hand-offs, withdrawn rounds, removed files, and more steps", () => {
  const r0 = teamRound({
    id: "r0",
    number: 0,
    status: "withdrawn",
    attachmentIds: ["gone"],
    withdrawnAt: "2026-10-19T00:00:00Z",
    requests: [
      request({ id: "old", status: "cancelled", cancelReason: "handed_off", handoffTo: "lee", handoffNote: "I’m away" }),
      request({ id: "closed", status: "cancelled", cancelReason: "round_closed" }),
    ],
  });
  const r1 = teamRound({
    id: "r1",
    number: 1,
    status: "approved",
    sentAt: "2026-12-06T00:00:00Z",
    moreSteps: true,
    afterApproval: "move_section",
    moveSectionName: "Review",
    requests: [request({ status: "approved" })],
  });
  const points = versionTimeline([r1, r0], [], attachments, nameOf);
  assert.equal(points[0].moreSteps, "On approval: move it to Review, don’t complete");
  assert.equal(points[1].tone, "grey");
  assert.equal(points[1].status, "Withdrawn");
  assert.deepEqual(points[1].files, [{ id: "gone", name: "A removed file", contentType: null, removed: true }]);
  assert.equal(points[1].outcomes.length, 1, "a request nobody needed to decide isn't an outcome");
  assert.deepEqual([points[1].outcomes[0].status, points[1].outcomes[0].handoffTo, points[1].outcomes[0].handoffNote], ["handed_off", "lee", "I’m away"]);
  assert.equal(versionOutcomeWord(points[1].outcomes[0], "Lee Second"), "Handed off to Lee Second");
  assert.equal(versionOutcomeWord({ status: "changes_requested" }), "Requested changes");
});

// --- 9: subtask names --------------------------------------------------------------------------------------

const FILE = "0f3a2b1c-1111-4222-8333-944455556666";
const ROUND = "1a2b3c4d-1111-4222-8333-944455556666";

test("a feedback subtask's file ref carries its round, and the parent opens it", () => {
  const line = assetRefLine({ id: FILE, name: "logo.png" }, "https://app.example", `team:${ROUND}`);
  assert.equal(line, `File: logo.png (https://app.example/attachments/${FILE}#round=team:${ROUND})`);
  assert.deepEqual(parseAssetRefs(line), [{ id: FILE, name: "logo.png", roundKey: `team:${ROUND}` }]);
  // Old lines still read; a bad key isn't written.
  assert.deepEqual(parseAssetRefs(`File: logo.png (/attachments/${FILE}?preview=1)`), [{ id: FILE, name: "logo.png" }]);
  assert.equal(assetRefLine({ id: FILE, name: "logo.png" }, null, "junk"), `File: logo.png (/attachments/${FILE})`);
  const assets = titleAssetsFor(line, [{ id: "own", name: "own.png", taskId: "child" }], "parent");
  assert.deepEqual(assets, [
    { id: FILE, name: "logo.png", roundKey: `team:${ROUND}`, contentType: null, taskId: "parent" },
    { id: "own", name: "own.png", taskId: "child" },
  ]);
  assert.equal(titleAssetsFor(line)[0].taskId, undefined, "no owner given: none set");
  const notes = feedbackSubtaskNotes({ feedback: "Bigger", from: "Sam", link: null, asset: { id: FILE, name: "logo.png" }, roundKey: `team:${ROUND}` });
  assert.match(notes, new RegExp(`#round=team:${ROUND}\\)`));
});
