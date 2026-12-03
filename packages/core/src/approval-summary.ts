// Dec 3 batch 47 (Avi's notes 1, 2, and 4): what the approval card says out loud and what it keeps behind
// its small (i). Pure and framework-free (unit-tested); the web app formats dates before passing them in.

import type { AfterApproval } from "./task-kinds";

export type DecideMode = "any" | "all";

export const DECIDE_MODE_LABELS: Record<DecideMode, string> = {
  any: "Any one can approve",
  all: "Everyone must approve",
};

// Note 2: "How they decide" means something only with two or more team approvers. With one, it's never
// shown and the setup stores "any" (one approver deciding is the same either way).
export function showDecideMode(approverCount: number): boolean {
  return approverCount > 1;
}

export function effectiveMode(approverCount: number, mode: DecideMode): DecideMode {
  return showDecideMode(approverCount) ? mode : "any";
}

// "move to Done" / "tell the assignee" / "complete the task".
export function followUpText(after: AfterApproval | null | undefined, sectionName: string | null | undefined): string {
  if (after === "move_section") return `move to ${sectionName?.trim() || "the chosen section"}`;
  if (after === "notify") return "tell the assignee";
  return "complete the task";
}

// "When approved: move to Done" (with an outside reviewer, it runs once everyone has approved).
export function followUpLine(
  after: AfterApproval | null | undefined,
  sectionName: string | null | undefined,
  twoStage = false,
): string {
  return `${twoStage ? "When everyone approves" : "When approved"}: ${followUpText(after, sectionName)}`;
}

export type InfoRow = { label: string; value: string; tone?: "danger" | "muted" };

// Note 1: the Team approver block's details, behind its (i). The block itself says only the status.
export function teamInfoRows(input: {
  approverCount: number;
  mode: DecideMode;
  // The approval due date, already formatted ("Nov 2"), or null.
  dueLabel: string | null;
  overdue?: boolean;
  after: AfterApproval | null | undefined;
  sectionName?: string | null;
  // The outside reviewer's first name (a two-stage approval), else null.
  outsideName?: string | null;
  // Reviewed at the same time as the outside reviewer.
  parallel?: boolean;
  // The round's number (for "round N+1 goes to both").
  round?: number | null;
  remindersOn?: boolean;
  roundOpen?: boolean;
}): InfoRow[] {
  const rows: InfoRow[] = [];
  if (showDecideMode(input.approverCount)) rows.push({ label: "How they decide", value: DECIDE_MODE_LABELS[input.mode] });
  rows.push(
    input.dueLabel
      ? { label: "Approval due", value: input.overdue ? `${input.dueLabel} (overdue)` : input.dueLabel, tone: input.overdue ? "danger" : undefined }
      : { label: "Approval due", value: "No due date", tone: "muted" },
  );
  if (input.approverCount > 0) {
    const twoStage = Boolean(input.outsideName);
    rows.push({ label: twoStage ? "When everyone approves" : "When approved", value: followUpText(input.after, input.sectionName) });
  }
  if (input.dueLabel && input.roundOpen) {
    rows.push(
      input.remindersOn === false
        ? { label: "Reminders", value: "Off", tone: "muted" }
        : { label: "Reminders", value: "The day before it’s due, and again once it’s overdue" },
    );
  }
  if (input.parallel && input.outsideName) {
    rows.push({
      label: "Both review",
      value: `The team and ${input.outsideName} review at the same time. It’s done when both approve; if either asks for changes, round ${(input.round ?? 0) + 1} goes to both.`,
    });
  }
  return rows;
}

// Note 1: the Outside reviewer block's details, behind its (i).
export function outsideInfoRows(input: {
  dueLabel: string | null;
  // "Sent by Isaiah · Dec 8", when a round went out.
  sent?: string | null;
  // "Email sent Dec 8 · delivered", when it went out without a problem.
  email?: string | null;
  // "Round 2 · 3 files · opened Dec 9" for an open round, or "Round 2 · 2 of 3 files approved" after.
  round?: string | null;
}): InfoRow[] {
  const rows: InfoRow[] = [
    { label: "How", value: "Reviews by email link, no login. Approves each file or pins comments." },
  ];
  if (input.round) rows.push({ label: "Round", value: input.round });
  rows.push(input.dueLabel ? { label: "Due", value: input.dueLabel } : { label: "Due", value: "No due date", tone: "muted" });
  if (input.sent) rows.push({ label: "Sent", value: input.sent });
  if (input.email) rows.push({ label: "Email", value: input.email });
  return rows;
}

// Note 4: who may change what happens when it's approved (mirrors approval_followup_changeable): anyone who
// may set it up while there's no preset; after that only a project Owner, the task's creator, or whoever
// chose the preset. The assignee alone may not (the preset protects the outcome from the sender).
export function canChangeFollowUp(input: { hasPreset: boolean; isOwner: boolean; isCreator: boolean; isSetter: boolean }): boolean {
  return !input.hasPreset || input.isOwner || input.isCreator || input.isSetter;
}

// Note 2 in the automation builder (Set task type → Approval): "How they decide" is offered only when the
// chosen approvers could be more than one person: more than one slot, or a People field (which may hold
// several). A person, a role, the assignee, or the creator is always one.
export function ruleApproversCouldBeSeveral(approvers: unknown): boolean {
  if (!Array.isArray(approvers)) return false;
  return approvers.length > 1 || approvers.some((v) => typeof v === "string" && v.startsWith("field:"));
}

export const FOLLOW_UP_LOCKED_NOTE =
  "Set in the approval setup. Only the task’s creator, whoever set it up, or a project Owner can change it.";
