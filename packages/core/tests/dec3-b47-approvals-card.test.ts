// Dec 3 batch 47, slice S1 (Avi's notes 1, 2, 4, 11): the approval card's short status and its (i), "How
// they decide" only with 2+ approvers, the preset outcome, and no "Feedback received" step.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canChangeFollowUp,
  DECIDE_MODE_LABELS,
  effectiveMode,
  followUpLine,
  followUpText,
  outsideInfoRows,
  ruleApproversCouldBeSeveral,
  showDecideMode,
  teamInfoRows,
} from "@alhc/core/approval-summary";
import { approvalTrack, type TrackTask } from "@alhc/core/approval-track";
import { applyApprovalChange } from "@alhc/core/approval-optimistic";
import { approvalStatusText, APPROVAL_FILTER_LABELS, isApprovalFilterKey } from "@alhc/core/task-kinds";
import type { ApprovalRound, TaskApprovalInfo } from "@alhc/core/api/task-pane/model";

function round(n: number, status: ApprovalRound["status"], extra: Partial<ApprovalRound> = {}): ApprovalRound {
  return {
    id: `r${n}`,
    number: n,
    status,
    mode: "any",
    finalText: "v1",
    attachmentIds: [],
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
    requests: [],
    ...extra,
  };
}

function info(rounds: ApprovalRound[], extra: Partial<TaskApprovalInfo> = {}): TaskApprovalInfo {
  return {
    approverIds: ["al"],
    mode: "any",
    dueOn: null,
    status: (rounds[0]?.status ?? "not_sent") as TaskApprovalInfo["status"],
    paused: false,
    waitingOnMe: false,
    rounds,
    ...extra,
  };
}

test("note 2: how they decide only with two or more approvers; one approver saves 'any'", () => {
  assert.equal(showDecideMode(0), false);
  assert.equal(showDecideMode(1), false);
  assert.equal(showDecideMode(2), true);
  assert.equal(effectiveMode(1, "all"), "any");
  assert.equal(effectiveMode(0, "all"), "any");
  assert.equal(effectiveMode(2, "all"), "all");
  assert.equal(effectiveMode(3, "any"), "any");
  assert.equal(DECIDE_MODE_LABELS.all, "Everyone must approve");
});

test("note 2 in automations: only when the approvers could be several people", () => {
  assert.equal(ruleApproversCouldBeSeveral(undefined), false);
  assert.equal(ruleApproversCouldBeSeveral([]), false);
  assert.equal(ruleApproversCouldBeSeveral(["11111111-1111-4111-8111-111111111111"]), false);
  assert.equal(ruleApproversCouldBeSeveral(["assignee"]), false);
  assert.equal(ruleApproversCouldBeSeveral(["project_role:abc"]), false, "a role is one person");
  assert.equal(ruleApproversCouldBeSeveral(["field:abc"]), true, "a People field may hold several");
  assert.equal(ruleApproversCouldBeSeveral(["assignee", "creator"]), true);
});

test("follow-up wording", () => {
  assert.equal(followUpText("move_section", "Done"), "move to Done");
  assert.equal(followUpText("move_section", null), "move to the chosen section");
  assert.equal(followUpText("notify", null), "tell the assignee");
  assert.equal(followUpText("complete", null), "complete the task");
  assert.equal(followUpText(null, null), "complete the task");
  assert.equal(followUpLine("move_section", "Done"), "When approved: move to Done");
  assert.equal(followUpLine("complete", null, true), "When everyone approves: complete the task");
});

test("note 1: the team block's (i) rows (mode only with 2+, due, outcome, reminders, both review)", () => {
  const one = teamInfoRows({ approverCount: 1, mode: "all", dueLabel: "Nov 2", overdue: true, after: "move_section", sectionName: "Done", roundOpen: true });
  assert.deepEqual(
    one.map((r) => r.label),
    ["Approval due", "When approved", "Reminders"],
  );
  assert.deepEqual(one[0], { label: "Approval due", value: "Nov 2 (overdue)", tone: "danger" });
  assert.equal(one[1].value, "move to Done");

  const two = teamInfoRows({
    approverCount: 2,
    mode: "all",
    dueLabel: null,
    after: "complete",
    outsideName: "Sarah",
    parallel: true,
    round: 2,
    roundOpen: true,
  });
  assert.deepEqual(two[0], { label: "How they decide", value: "Everyone must approve" });
  assert.deepEqual(two[1], { label: "Approval due", value: "No due date", tone: "muted" });
  assert.equal(two[2].label, "When everyone approves");
  assert.ok(!two.some((r) => r.label === "Reminders"), "no due date, no reminders row");
  assert.match(two.at(-1)!.value, /The team and Sarah review at the same time\..*round 3 goes to both\./);

  const none = teamInfoRows({ approverCount: 0, mode: "any", dueLabel: "Dec 9", after: "complete", remindersOn: false, roundOpen: true });
  assert.ok(!none.some((r) => r.label === "When approved"), "nothing to approve yet");
  assert.deepEqual(none.at(-1), { label: "Reminders", value: "Off", tone: "muted" });
});

test("note 1: the outside block's (i) rows", () => {
  const locked = outsideInfoRows({ dueLabel: "Dec 15" });
  assert.equal(locked[0].value, "Reviews by email link, no login. Approves each file or pins comments.");
  assert.deepEqual(locked[1], { label: "Due", value: "Dec 15" });
  const open = outsideInfoRows({ dueLabel: null, round: "Round 2 · 3 files · not opened yet", sent: "By Isaiah · Dec 8", email: "Sent Dec 8 · delivered" });
  assert.deepEqual(
    open.map((r) => r.label),
    ["How", "Round", "Due", "Sent", "Email"],
  );
});

test("note 4: who may change the preset outcome (mirrors approval_followup_changeable)", () => {
  const base = { hasPreset: true, isOwner: false, isCreator: false, isSetter: false };
  assert.equal(canChangeFollowUp({ ...base, hasPreset: false }), true, "no preset: anyone who may set it up");
  assert.equal(canChangeFollowUp(base), false, "the assignee / another Editor");
  assert.equal(canChangeFollowUp({ ...base, isOwner: true }), true);
  assert.equal(canChangeFollowUp({ ...base, isCreator: true }), true);
  assert.equal(canChangeFollowUp({ ...base, isSetter: true }), true);
});

test("note 11: no paused wording, and the track sends it back to the assignee", () => {
  assert.equal(approvalStatusText("changes_requested", true), "Changes requested");
  assert.equal(approvalStatusText("rejected", true), "Rejected");
  assert.ok(isApprovalFilterKey("paused"), "saved views keep their key");
  assert.equal(APPROVAL_FILTER_LABELS.paused, "Back with the assignee (not sent again yet)");

  const task: TrackTask = {
    kind: "approval",
    completedAt: null,
    assigneeId: "cg",
    approval: info([round(1, "changes_requested", { decidedAt: "2026-12-02T10:00:00Z" })], { status: "changes_requested", paused: true }),
    externalReview: null,
  };
  const track = approvalTrack(task, { nameOf: () => "Al" })!;
  assert.equal(track.steps[0].status, "Back with the assignee for changes");
  assert.ok(!JSON.stringify(track).includes("Paused"), "nothing on the track says paused");
});

test("note 11: decide still marks it 'not sent again yet'; nothing waits on it", () => {
  const pending = info([
    round(1, "pending", {
      requests: [
        {
          id: "q1",
          subtaskId: null,
          approverId: "al",
          requestedBy: "cg",
          ruleName: null,
          note: null,
          status: "pending",
          decidedAt: null,
          decisionNote: null,
          createdAt: "2026-12-01T10:00:00Z",
          roundId: "r1",
          cancelReason: null,
          handoffTo: null,
          handoffNote: null,
        },
      ],
    }),
  ], { status: "pending" });
  const next = applyApprovalChange(pending, { type: "decide", requestId: "q1", decision: "changes_requested", note: "Bigger", by: "al", at: "2026-12-02T00:00:00Z" });
  assert.equal(next.status, "changes_requested");
  assert.equal(next.rounds[0].acknowledgedAt, null, "sending again marks it read (on the server)");
});
