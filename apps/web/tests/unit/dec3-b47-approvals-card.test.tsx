// Dec 3 batch 47, slice S1 (Avi's notes 1, 2, 4, 11): one short status line per block with the rest behind
// a small (i); "How they decide" only with 2+ approvers; the setup's outcome read-only on Ready for
// approval; no "Feedback received" step.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { ProjectAccessProvider } from "@/components/project/project-access";
import { ToastProvider } from "@/components/toast";
import { InfoHint, InfoRows } from "@/components/info-hint";
import { ApprovalTaskBanner } from "@/components/task/task-approval-banner";
import { TaskReviewSection } from "@/components/task/review-blocks";
import { ApprovalSetupDialog } from "@/components/task/approval-setup-dialog";
import { SendForApprovalDialog, presetNotSendable, presetSectionUnusable } from "@/components/task/send-for-approval-dialog";
import { ApprovalStatusBadge } from "@/components/project/task-meta";
import { approvalTrack } from "@alhc/core/approval-track";
import { FOLLOW_UP_LOCKED_NOTE } from "@alhc/core/approval-summary";
import type { Profile } from "@alhc/core/api/people/model";
import type { ApprovalRound, TaskApprovalInfo, TaskDetail } from "@alhc/core/api/task-pane/model";

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };

function render(node: ReactNode, role: "editor" | "commenter" = "editor") {
  return renderToStaticMarkup(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/projects/p1/list">
        <SearchParamsContext.Provider value={new URLSearchParams() as never}>
          <ToastProvider>
            <ProjectAccessProvider role={role}>{node}</ProjectAccessProvider>
          </ToastProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
}

const people: Profile[] = [
  { id: "sam", email: "sam@example.com", full_name: "Sam Approver", avatar_url: null },
  { id: "lee", email: "lee@example.com", full_name: "Lee Second", avatar_url: null },
  { id: "me", email: "me@example.com", full_name: "Mo Me", avatar_url: null },
];

function round(extra: Partial<ApprovalRound> = {}): ApprovalRound {
  return {
    id: "r1",
    number: 1,
    status: "changes_requested",
    mode: "any",
    finalText: "Final copy",
    attachmentIds: [],
    moreSteps: false,
    afterApproval: "complete",
    moveSectionId: null,
    moveSectionName: null,
    dueOn: null,
    sentBy: "me",
    sentAt: "2026-12-01T10:00:00Z",
    decidedBy: "sam",
    decidedAt: "2026-12-02T10:00:00Z",
    acknowledgedAt: null,
    withdrawnAt: null,
    requests: [],
    ...extra,
  };
}

function info(extra: Partial<TaskApprovalInfo> = {}): TaskApprovalInfo {
  return { approverIds: ["sam"], mode: "any", dueOn: null, status: "not_sent", paused: false, waitingOnMe: false, rounds: [], ...extra };
}

function task(overrides: Partial<TaskDetail> = {}): TaskDetail {
  return {
    id: "t1",
    title: "Spring flyer",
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
    assigneeId: "me",
    homeProjectId: "p1",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    source: "manual",
    requestLabel: null,
    canAssignRequestNumber: false,
    submission: null,
    submitterResponses: false,
    replyThread: null,
    approvals: [],
    approval: info(),
    projectNumbers: {},
    subtasks: [],
    parentTaskId: null,
    ancestors: [],
    isSubtask: false,
    memberships: [
      { projectId: "p1", projectName: "Launch", sectionId: "s1", sections: [{ id: "s1", name: "To do" }, { id: "s2", name: "Done" }] },
    ],
    fields: [],
    fieldValues: {},
    followerIds: [],
    attachments: [],
    attachmentLinks: [],
    comments: [],
    commentTotal: 0,
    olderComments: null,
    stories: [],
    mentionTeams: [],
    viewerRole: "editor",
    memberRoles: { me: "editor", sam: "commenter", lee: "editor" },
    tagIds: [],
    isPrivate: false,
    privateReaderIds: [],
    ...overrides,
  };
}

const button = (html: string, label: string) => new RegExp(`<button[^>]*>(?:<svg[^>]*>.*?</svg>)?${label}</button>`).test(html);

test("InfoHint: a labelled (i) closed until hovered, clicked, or opened from the keyboard", () => {
  const html = renderToStaticMarkup(
    <InfoHint label="Approval details">
      <InfoRows rows={[{ label: "Approval due", value: "Nov 2 (overdue)", tone: "danger" }]} />
    </InfoHint>,
  );
  assert.match(html, /<button type="button" aria-label="Approval details" aria-expanded="false"/);
  assert.match(html, /data-info-hint=""/);
  assert.doesNotMatch(html, /Nov 2/, "the details aren't drawn until it opens");
  const rows = renderToStaticMarkup(<InfoRows rows={[{ label: "Approval due", value: "Nov 2 (overdue)", tone: "danger" }]} />);
  assert.match(rows, /<dt[^>]*>Approval due<\/dt><dd class="[^"]*text-red-700[^"]*">Nov 2 \(overdue\)<\/dd>/);

  // How it behaves (no DOM in these tests): read from its source.
  const src = readFileSync("src/components/info-hint.tsx", "utf8");
  assert.match(src, /registerPopover\(/, "one popover at a time; the pane's Esc respects it");
  assert.match(src, /e\.key !== "Escape"[\s\S]*e\.preventDefault\(\);\s*close\(true\)/, "Esc closes it (ours, not the pane's) and refocuses the (i)");
  assert.match(src, /pointerType === "touch"/, "no hover on touch: a tap pins it");
  assert.match(src, /max-w-\[calc\(100vw-16px\)\]/, "fits a 390 px screen");
  assert.match(src, /role="dialog"/);
});

test("note 1: the team block has one status line; the rest is behind its (i)", () => {
  const html = render(
    <ApprovalTaskBanner
      task={task({ approval: info({ dueOn: "2026-11-02", followUp: { afterApproval: "move_section", sectionId: "s2", reminders: true } }) })}
      profiles={people}
      memberId="me"
    />,
  );
  assert.doesNotMatch(html, /data-approval-meta/, "no meta line any more");
  assert.match(html, /aria-label="Approval details"/);
  assert.doesNotMatch(html, /Any one can approve|Approval due Nov 2|move to Done/, "mode, due date, and outcome are behind the (i)");
  assert.match(html, /data-approval-pill=""/);
});

test("note 1: the outside block's explanation is behind its (i); the parallel note moved too", () => {
  const t = task({
    approval: info({ status: "pending", rounds: [round({ status: "pending", decidedBy: null, decidedAt: null })] }),
    externalReview: {
      reviewer: { email: "sarah@example.org", name: "Sarah K.", source: "task" },
      saved: { email: "sarah@example.org", name: "Sarah K.", source: "task" },
      plan: { order: "sequential", dueOn: "2026-12-15" },
      latest: null,
    } as TaskDetail["externalReview"],
  });
  const track = approvalTrack(t, { nameOf: (id) => people.find((p) => p.id === id)?.full_name ?? "Someone" })!;
  const html = render(<TaskReviewSection task={t} profiles={people} memberId="me" track={track} onOpenReviewTab={() => {}} />);
  assert.match(html, /data-review-block="outside"/);
  assert.doesNotMatch(html, /Reviews by email link/, "how it works is behind the (i)");
  assert.match(html, /aria-label="How the outside review works"/);
  assert.doesNotMatch(html, /data-outside-meta|data-parallel-note/);
});

test("note 2: the setup asks how they decide only with two or more approvers", () => {
  const one = render(<ApprovalSetupDialog task={task()} profiles={people} onClose={() => {}} />);
  assert.doesNotMatch(one, /How they decide|data-decide-mode/);
  const two = render(<ApprovalSetupDialog task={task({ approval: info({ approverIds: ["sam", "lee"] }) })} profiles={people} onClose={() => {}} />);
  assert.match(two, /data-decide-mode=""/);
  assert.match(two, /How they decide/);
  const src = readFileSync("src/components/task/approval-setup-dialog.tsx", "utf8");
  assert.match(src, /approvers: \{ approverIds: draft\.approverIds, mode, dueOn: draft\.dueOn \}/, "saves the effective mode ('any' with one)");
});

test("note 4: the setup's outcome is read-only for people who may not change it", () => {
  const locked = render(
    <ApprovalSetupDialog
      task={task({ approval: info({ followUp: { afterApproval: "move_section", sectionId: "s2", reminders: true, canChange: false } }) })}
      profiles={people}
      onClose={() => {}}
    />,
  );
  assert.match(locked, /data-follow-up-locked=""/);
  assert.ok(locked.includes(FOLLOW_UP_LOCKED_NOTE.replace(/’/g, "’")));
  const open = render(
    <ApprovalSetupDialog
      task={task({ approval: info({ followUp: { afterApproval: "move_section", sectionId: "s2", reminders: true, canChange: true } }) })}
      profiles={people}
      onClose={() => {}}
    />,
  );
  assert.doesNotMatch(open, /data-follow-up-locked=""/);
});

test("note 4: Ready for approval says the preset outcome; Change only for who may", () => {
  const preset = { afterApproval: "move_section" as const, sectionId: "s2", reminders: true };
  const canChange = render(
    <SendForApprovalDialog task={task({ approval: info({ followUp: { ...preset, canChange: true } }) })} profiles={people} onClose={() => {}} />,
  );
  assert.match(canChange, /data-when-approved-readonly=""/);
  assert.match(canChange, /When approved:.*<b[^>]*>move to Done<\/b>/);
  assert.match(canChange, /data-when-approved-change=""/);
  assert.doesNotMatch(canChange, /data-when-approved=""/, "no outcome cards until Change");

  const cannot = render(
    <SendForApprovalDialog task={task({ approval: info({ followUp: { ...preset, canChange: false } }) })} profiles={people} onClose={() => {}} />,
    "commenter",
  );
  assert.match(cannot, /data-when-approved-readonly=""/);
  assert.doesNotMatch(cannot, /data-when-approved-change/);
  assert.match(cannot, /data-when-approved-locked=""/);

  const gone = render(
    <SendForApprovalDialog
      task={task({ approval: info({ followUp: { afterApproval: "move_section", sectionId: "s-removed", reminders: true, canChange: false } }) })}
      profiles={people}
      onClose={() => {}}
    />,
  );
  assert.match(gone, /isn’t in this task’s projects anymore/);

  const none = render(<SendForApprovalDialog task={task()} profiles={people} onClose={() => {}} />);
  assert.match(none, /data-when-approved=""/, "no preset: the choice is asked here");

  const src = readFileSync("src/components/task/send-for-approval-dialog.tsx", "utf8");
  assert.match(src, /moreSteps: draft\.moreSteps,\s*afterApproval: after,\s*moveSectionId: after === "move_section" \? draft\.moveSectionId : null/);
});

test("note 11: after changes the next step is upload and send again; no Paused anywhere", () => {
  for (const status of ["changes_requested", "rejected"] as const) {
    const html = render(
      <ApprovalTaskBanner
        task={task({ approval: info({ status, paused: true, rounds: [round({ status })] }) })}
        profiles={people}
        memberId="me"
      />,
    );
    assert.ok(button(html, "Upload new version"), status);
    assert.doesNotMatch(html, /Feedback received|Rejection received|Paused|paused/, status);
  }
  assert.doesNotMatch(renderToStaticMarkup(<ApprovalStatusBadge status="rejected" paused />), /Paused/);
  const actions = readFileSync("src/lib/actions/approvals.ts", "utf8");
  assert.doesNotMatch(actions, /acknowledgeApproval/, "nothing in the app marks feedback received any more");
});

test("review F2: a move-to-section preset that can't be used doesn't lock the outcome (subtasks, removed sections)", () => {
  assert.equal(presetSectionUnusable("move_section", "Done", false), false);
  assert.equal(presetSectionUnusable("move_section", null, false), true, "the section is gone");
  assert.equal(presetSectionUnusable("move_section", "Done", true), true, "a subtask has no section of its own");
  assert.equal(presetSectionUnusable("complete", null, true), false);
  assert.equal(presetSectionUnusable(null, null, false), false);

  const locked = { afterApproval: "move_section" as const, sectionId: "s2", reminders: true, canChange: false };
  // A subtask's pane shows its parent's projects, so the section is found; it still can't be moved there.
  const sub = render(
    <SendForApprovalDialog task={task({ isSubtask: true, approval: info({ followUp: locked }) })} profiles={people} onClose={() => {}} />,
    "commenter",
  );
  assert.match(sub, /A subtask can’t be moved to a section\./);
  assert.match(sub, /data-when-approved-change=""/, "Change is offered even to someone the preset would lock");
  assert.doesNotMatch(sub, /data-when-approved-locked/);

  const gone = render(
    <SendForApprovalDialog
      task={task({ approval: info({ followUp: { ...locked, sectionId: "s-removed" } }) })}
      profiles={people}
      onClose={() => {}}
    />,
    "commenter",
  );
  assert.match(gone, /isn’t in this task’s projects anymore\./);
  assert.match(gone, /data-when-approved-change=""/);
});

test("review fix: a preset this viewer can't send opens the choice with Change, and never sends its move", () => {
  assert.equal(presetNotSendable("move_section", false), true);
  assert.equal(presetNotSendable("move_section", true), false);
  assert.equal(presetNotSendable("move_section", undefined), false, "older data keeps the preset");
  assert.equal(presetNotSendable(null, false), false, "no preset: nothing to send as is");

  // A "move to Done" chosen before batch 47 (nobody recorded) and a Commenter assignee who isn't an Editor there.
  const legacy = { afterApproval: "move_section" as const, sectionId: "s2", reminders: true, setBy: null, canChange: false, usable: false };
  const html = render(
    <SendForApprovalDialog task={task({ editableProjectIds: [], approval: info({ followUp: legacy }) })} profiles={people} onClose={() => {}} />,
    "commenter",
  );
  assert.match(html, /data-when-approved=""/, "the outcome choice is open");
  assert.doesNotMatch(html, /data-when-approved-readonly|data-when-approved-locked/, "not shown as a locked preset");
  assert.match(html, /data-when-approved-unusable=""/);
  assert.match(html, /The setup chose “move to Done”, but you can’t send that\./);

  // The same preset, usable: still locked for a Commenter (no Change).
  const usable = render(
    <SendForApprovalDialog task={task({ approval: info({ followUp: { ...legacy, usable: true } }) })} profiles={people} onClose={() => {}} />,
    "commenter",
  );
  assert.match(usable, /data-when-approved-locked=""/);
  assert.doesNotMatch(usable, /data-when-approved-unusable/);

  const src = readFileSync("src/components/task/send-for-approval-dialog.tsx", "utf8");
  assert.match(src, /if \(usePreset && presetUnsendable\) \{\s*setChanging\(true\);\s*return;/, "a guard before sending");
});
