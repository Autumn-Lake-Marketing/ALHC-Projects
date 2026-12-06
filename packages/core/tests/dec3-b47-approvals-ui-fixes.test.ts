// Batch 47 review fixes (approvals UI): the Review tab's round on screen for a text-only round (F4), the
// approver's round message as feedback (F6), a feedback pill's highlight on a pinned decision (F7), and the
// round a team pin row belongs to (F8, through FileComment.requestId).
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileComments, latestRoundKey, resolveHighlightKey, reviewTabFilesFor, reviewTabShown } from "@alhc/core/review-tab";
import { versionTimeline } from "@alhc/core/version-timeline";
import type { ApprovalRound, TaskApproval, TaskAttachment } from "@alhc/core/api/task-pane/model";
import type { TeamPin } from "@alhc/core/api/approvals/model";

const att = (id: string, fileName: string): TaskAttachment => ({
  id,
  fileName,
  contentType: "image/png",
  sizeBytes: 100,
  uploadedBy: "u",
  createdAt: "2026-12-01T00:00:00Z",
});
const attachments = [att("a1", "flyer.png"), att("a2", "print.png")];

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

const round = (over: Partial<ApprovalRound>): ApprovalRound => ({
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

const nameOf = (id: string) => ({ sam: "Sam Approver", cg: "CA Green" })[id] ?? "Someone";
const roundFileNames = (r: Pick<ApprovalRound, "attachmentIds">) =>
  r.attachmentIds.flatMap((id) => attachments.filter((a) => a.id === id).map((a) => a.fileName));

// Round 1 had files and came back with changes; round 2 went out with final text only and is pending.
const r1 = round({
  status: "changes_requested",
  requests: [request({ status: "changes_requested", decidedAt: "2026-12-06T10:00:00Z", decisionNote: "Make the logo bigger." })],
});
const r2 = round({ id: "r2", number: 2, attachmentIds: [], finalText: "Final copy only", sentAt: "2026-12-07T10:00:00Z", requests: [request({ id: "q2" })] });

test("F4: a text-only round falls back to the latest files and isn't an older round on screen", () => {
  const rounds = [r2, r1];
  assert.equal(latestRoundKey(rounds, [], attachments), "team:r1");
  // Before the fix: [] — the tab drew "No files yet." although round 1's files exist.
  assert.deepEqual(
    reviewTabFilesFor("team:r2", rounds, [], attachments).map((f) => f.attachmentId),
    ["a1", "a2"],
  );
  const shown = reviewTabShown("team:r2", rounds, [], attachments);
  assert.equal(shown.key, "team:r1", "the latest round with files is what's on screen");
  assert.equal(shown.files.length, 2);
  // A round with files keeps its own key (an older round on screen).
  assert.equal(reviewTabShown("team:r1", rounds, [], attachments).key, "team:r1");
  // No key and an unknown key: the latest.
  assert.equal(reviewTabShown(null, rounds, [], attachments).key, "team:r1");
  assert.equal(reviewTabShown("team:gone", rounds, [], attachments).key, "team:r1");
  // The timeline still calls the text-only round 2 the current point (the tab treats it as the latest).
  const points = versionTimeline(rounds, [], attachments, nameOf);
  assert.equal(points[0].key, "team:r2");
  assert.equal(points[0].current, true);
});

test("F6: a Request changes with only a message shows it as the approver's feedback on each file", () => {
  const comments = fileComments({ attachmentId: "a1", name: "flyer.png" }, [r1], [], { nameOf, roundFileNames });
  assert.equal(comments.length, 1);
  assert.equal(comments[0].key, "teamnote:q1");
  assert.equal(comments[0].role, "team");
  assert.equal(comments[0].text, "Make the logo bigger.");
  assert.equal(comments[0].requestId, "q1");
  assert.equal(comments[0].round, 1);
  // The same message on the round's other file.
  assert.equal(fileComments({ attachmentId: "a2", name: "print.png" }, [r1], [], { nameOf, roundFileNames })[0]?.key, "teamnote:q1");
  // Per-file lines and the message: both, the line first.
  const mixed = round({
    status: "changes_requested",
    requests: [request({ status: "changes_requested", decidedAt: "2026-12-06T10:00:00Z", decisionNote: "✗ flyer.png: Crop it\n\nAlso fix the date." })],
  });
  assert.deepEqual(
    fileComments({ attachmentId: "a1", name: "flyer.png" }, [mixed], [], { nameOf, roundFileNames }).map((c) => [c.key, c.text]),
    [
      ["team:q1", "Crop it"],
      ["teamnote:q1", "Also fix the date."],
    ],
  );
  // An approval's note isn't feedback.
  const approved = round({
    status: "approved",
    requests: [request({ status: "approved", decidedAt: "2026-12-06T10:00:00Z", decisionNote: "✓ flyer.png: approved\n\nLovely." })],
  });
  assert.deepEqual(fileComments({ attachmentId: "a1", name: "flyer.png" }, [approved], [], { nameOf, roundFileNames }), []);
});

const pin = (over: Partial<TeamPin>): TeamPin =>
  ({
    id: "p1",
    roundId: "r1",
    requestId: "q1",
    attachmentId: "a1",
    authorId: "sam",
    number: 1,
    page: null,
    x: 0.5,
    y: 0.5,
    time: null,
    body: "Logo here",
    createdAt: "2026-12-06T10:00:00Z",
    ...over,
  }) as TeamPin;

test("F7 / F8: a pinned decision's rows carry the request; a pill's team:<request> lights its first row", () => {
  const pinned = round({
    status: "changes_requested",
    requests: [request({ status: "changes_requested", decidedAt: "2026-12-06T10:00:00Z", decisionNote: "✗ flyer.png: Logo here\n\nThanks!" })],
  });
  const comments = fileComments({ attachmentId: "a1", name: "flyer.png" }, [pinned], [], {
    nameOf,
    roundFileNames,
    teamPins: [pin({}), pin({ id: "p2", number: 2, body: "And here" })],
  });
  assert.deepEqual(
    comments.map((c) => c.key),
    ["teampin:p1", "teampin:p2", "teamnote:q1"],
  );
  assert.ok(comments.every((c) => c.requestId === "q1"), "every row knows its request (so its round)");
  // Before the fix nothing matched "team:q1" (the note line is replaced by the pins).
  assert.equal(resolveHighlightKey("team:q1", comments), "teampin:p1");
  // A key that is there is itself; another request or kind is nothing.
  assert.equal(resolveHighlightKey("teamnote:q1", comments), "teamnote:q1");
  assert.equal(resolveHighlightKey("team:q9", comments), null);
  assert.equal(resolveHighlightKey("comment:c1", comments), null);
});
