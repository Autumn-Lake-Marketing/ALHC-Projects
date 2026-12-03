// Batch 47 (note 10): a task's approval history as a version timeline, modeled on Internal DAM's file page
// (a line down the left with one point per version). Each point is one round sent for review — the team's
// round (with the outside reviewer's answer on the same files folded in as an amber outcome), or an outside
// round on its own (a task reviewed only outside) — with its files, who sent it and when, and how each
// reviewer answered. Pure, so the unit tests can pin it; the pane and the Review tab draw it.
//
// "Round N · vN": the round number is the round's own; the version goes up only when the files change (a
// round sent again with the same files keeps its version: "Round 3 · v2").

import type { ApprovalRound, TaskApproval, TaskAttachment } from "./api/task-pane/model";
import type { TaskReviewRound } from "./review-checks";
import { parseDecisionNote } from "./approval-feedback";
import { outsideReviewerName, outsideRoundStatus, teamRoundStatus, type RoundTone } from "./review-tab";

export type VersionOutcomeStatus =
  | "pending"
  | "approved"
  | "changes_requested"
  | "rejected"
  | "handed_off"
  | "removed"
  | "cancelled"
  | "withdrawn"
  | "superseded";

export type VersionOutcome = {
  key: string;
  role: "team" | "outside";
  // The approver (team); null for the outside reviewer (not a member).
  personId: string | null;
  // The outside reviewer's first name; "" for a team approver (the caller names members).
  name: string;
  status: VersionOutcomeStatus;
  at: string | null;
  handoffTo: string | null;
  handoffNote: string | null;
  // Notes on files (team ✗ lines and an overall note) or pins (outside).
  feedbackCount: number;
};

export type VersionFile = { id: string; name: string; contentType: string | null; removed: boolean };

export type VersionPoint = {
  // "team:<round id>" / "outside:<review id>": the Review tab's round key.
  key: string;
  role: "team" | "outside";
  round: number;
  version: number;
  sentAt: string;
  sentBy: string | null;
  files: VersionFile[];
  finalText: string | null;
  // The round's outcome in plain words (teamRoundStatus / outsideRoundStatus) and its color.
  status: string;
  tone: RoundTone;
  outcomes: VersionOutcome[];
  open: boolean;
  // The newest point.
  current: boolean;
  acknowledgedAt: string | null;
  withdrawnAt: string | null;
  // "On approval: move it to Review, don’t complete" (a round with more steps after approval).
  moreSteps: string | null;
};

type Attachment = Pick<TaskAttachment, "id" | "fileName" | "contentType">;

function teamOutcome(request: TaskApproval, fileNames: string[]): VersionOutcome | null {
  let status: VersionOutcomeStatus;
  switch (request.status) {
    case "pending":
    case "approved":
    case "changes_requested":
    case "rejected":
      status = request.status;
      break;
    default:
      // Nobody needed to decide once the round was settled: not an outcome worth a line.
      if (request.cancelReason === "round_closed") return null;
      status =
        request.cancelReason === "handed_off"
          ? "handed_off"
          : request.cancelReason === "withdrawn"
            ? "withdrawn"
            : request.cancelReason === "reassigned"
              ? "removed"
              : "cancelled";
  }
  let feedbackCount = 0;
  if (request.decisionNote && (status === "changes_requested" || status === "rejected")) {
    const parsed = parseDecisionNote(request.decisionNote, fileNames);
    feedbackCount = parsed.files.filter((f) => !f.approved).length + (parsed.overall ? 1 : 0);
  }
  return {
    key: `team:${request.id}`,
    role: "team",
    personId: request.approverId,
    name: "",
    status,
    at: request.decidedAt,
    handoffTo: status === "handed_off" ? (request.handoffTo ?? null) : null,
    handoffNote: status === "handed_off" ? (request.handoffNote ?? null) : null,
    feedbackCount,
  };
}

const OUTSIDE_STATUS: Record<TaskReviewRound["status"], VersionOutcomeStatus> = {
  pending: "pending",
  approved: "approved",
  changes_requested: "changes_requested",
  superseded: "superseded",
  cancelled: "withdrawn",
};

function outsideOutcome(round: TaskReviewRound): VersionOutcome {
  return {
    key: `outside:${round.id}`,
    role: "outside",
    personId: null,
    name: outsideReviewerName(round),
    status: OUTSIDE_STATUS[round.status] ?? "cancelled",
    at: round.decidedAt,
    handoffTo: null,
    handoffNote: null,
    feedbackCount: round.pins.length,
  };
}

function moreStepsText(round: Pick<ApprovalRound, "moreSteps" | "afterApproval" | "moveSectionName">): string | null {
  if (!round.moreSteps) return null;
  return round.afterApproval === "move_section"
    ? `On approval: move it to ${round.moveSectionName ?? "the chosen section"}, don’t complete`
    : "On approval: notify, don’t complete";
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id) => b.includes(id));

export function versionTimeline(
  teamRounds: readonly ApprovalRound[],
  outsideRounds: readonly TaskReviewRound[],
  attachments: readonly Attachment[],
  nameOf: (id: string) => string,
): VersionPoint[] {
  const byId = new Map(attachments.map((a) => [a.id, a] as const));
  const fileOf = (id: string, fallback?: { name: string; contentType: string | null }): VersionFile => {
    const a = byId.get(id);
    if (a) return { id, name: a.fileName, contentType: a.contentType, removed: false };
    return { id, name: fallback?.name ?? "A removed file", contentType: fallback?.contentType ?? null, removed: true };
  };

  // Each outside round joins the newest team round sent before it that holds one of its files.
  const teamByTime = [...teamRounds].sort((a, b) => b.sentAt.localeCompare(a.sentAt));
  const joined = new Map<string, TaskReviewRound[]>();
  const alone: TaskReviewRound[] = [];
  for (const outside of outsideRounds) {
    const ids = outside.assets.map((a) => a.attachmentId);
    const team = teamByTime.find((r) => r.sentAt <= outside.createdAt && r.attachmentIds.some((id) => ids.includes(id)));
    if (team) joined.set(team.id, [...(joined.get(team.id) ?? []), outside]);
    else alone.push(outside);
  }

  const points: (Omit<VersionPoint, "version" | "current"> & { fileIds: string[] })[] = [];
  for (const round of teamRounds) {
    const files = round.attachmentIds.map((id) => fileOf(id));
    const names = files.filter((f) => !f.removed).map((f) => f.name);
    const outside = [...(joined.get(round.id) ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    points.push({
      key: `team:${round.id}`,
      role: "team",
      round: round.number,
      sentAt: round.sentAt,
      sentBy: round.sentBy,
      files,
      fileIds: round.attachmentIds,
      finalText: round.finalText?.trim() || null,
      ...teamRoundStatus(round, nameOf),
      outcomes: [
        ...round.requests.flatMap((r) => teamOutcome(r, names) ?? []),
        ...outside.map(outsideOutcome),
      ],
      open: round.status === "pending",
      acknowledgedAt: round.acknowledgedAt,
      withdrawnAt: round.withdrawnAt,
      moreSteps: moreStepsText(round),
    });
  }
  for (const round of alone) {
    points.push({
      key: `outside:${round.id}`,
      role: "outside",
      round: round.round,
      sentAt: round.createdAt,
      sentBy: round.senderId,
      files: round.assets.map((a) => fileOf(a.attachmentId, { name: a.name, contentType: a.contentType })),
      fileIds: round.assets.map((a) => a.attachmentId),
      finalText: round.message?.trim() || null,
      ...outsideRoundStatus(round),
      outcomes: [outsideOutcome(round)],
      open: round.status === "pending",
      acknowledgedAt: null,
      withdrawnAt: null,
      moreSteps: null,
    });
  }

  // Versions, oldest first: a new version whenever the files change.
  const oldest = [...points].sort((a, b) => a.sentAt.localeCompare(b.sentAt) || (a.role === "team" ? -1 : 1));
  const versions = new Map<string, number>();
  let version = 0;
  let previous: string[] | null = null;
  for (const point of oldest) {
    if (previous === null || !sameSet(previous, point.fileIds)) version++;
    versions.set(point.key, version);
    previous = point.fileIds;
  }
  const newest = oldest.reverse();
  return newest.map((point, i) => {
    const out: VersionPoint & { fileIds?: string[] } = { ...point, version: versions.get(point.key) ?? 1, current: i === 0 };
    delete out.fileIds;
    return out;
  });
}

// One reviewer's answer in a few words ("Approved", "Requested changes", "Handed off to Lee", …).
export function versionOutcomeWord(outcome: Pick<VersionOutcome, "status">, handoffName?: string | null): string {
  switch (outcome.status) {
    case "pending":
      return "Reviewing";
    case "approved":
      return "Approved";
    case "changes_requested":
      return "Requested changes";
    case "rejected":
      return "Rejected";
    case "handed_off":
      return handoffName ? `Handed off to ${handoffName}` : "Handed off";
    case "removed":
      return "Removed as an approver";
    case "withdrawn":
      return "Withdrawn";
    case "superseded":
      return "Replaced by a newer round";
    default:
      return "Cancelled";
  }
}
