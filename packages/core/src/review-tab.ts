// Nov 24 batch 45: the task card's Review tab (docs/design/task-card/png/06-review-tab.png) as pure data —
// which files the tab shows, each file's status for each reviewer (the blue team approver chip, the amber
// outside reviewer chip), the comments on one file, and the team's and the outside reviewer's rounds
// merged newest first. The tab draws it; the tests pin it.
//
// Sources: the team's approval rounds (TaskApprovalInfo.rounds; each approver's per-file decision note is
// the "✓ / ✗ name: note" lines approverDecisionNote() writes) and the outside reviewer's review checks
// (TaskReviewRound: the round's files as assets, the reviewer's pins on them). An outside round answered
// with changes says which files have pins; a file without a pin in such a round is "answered" (its own
// note, if any, isn't in this data).

import type { ApprovalRound, TaskApproval, TaskAttachment, TaskComment } from "./api/task-pane/model";
import type { ReviewPin, TaskReviewRound } from "./review-checks";
import type { ApprovalTrack, TrackState } from "./approval-track";
import { parseDecisionNote } from "./approval-feedback";
import type { TeamPin } from "./api/approvals/model";

export type ReviewTabFile = {
  attachmentId: string;
  name: string;
  contentType: string | null;
  size: number | null;
  // The asset of the latest outside round that shows this file (pins point at it), else null.
  outsideAssetId: string | null;
  outsideRoundId: string | null;
};

// The files the tab shows: the latest team round's files (the task's attachments still there), else the
// latest outside round's. Each is linked to the latest outside round that holds the same attachment.
export function reviewTabFiles(
  teamRounds: readonly Pick<ApprovalRound, "attachmentIds">[],
  outsideRounds: readonly Pick<TaskReviewRound, "id" | "assets">[],
  attachments: readonly Pick<TaskAttachment, "id" | "fileName" | "contentType" | "sizeBytes">[],
): ReviewTabFile[] {
  const outsideFor = (attachmentId: string) => {
    for (const round of outsideRounds) {
      const asset = round.assets.find((a) => a.attachmentId === attachmentId);
      if (asset) return { outsideAssetId: asset.id, outsideRoundId: round.id };
    }
    return { outsideAssetId: null, outsideRoundId: null };
  };
  const team = teamRounds.find((r) => r.attachmentIds.length > 0);
  if (team) {
    const byId = new Map(attachments.map((a) => [a.id, a] as const));
    const files = team.attachmentIds.flatMap((id) => {
      const a = byId.get(id);
      return a ? [{ attachmentId: a.id, name: a.fileName, contentType: a.contentType, size: a.sizeBytes, ...outsideFor(a.id) }] : [];
    });
    if (files.length) return files;
  }
  const outside = outsideRounds.find((r) => r.assets.length > 0);
  if (!outside) return [];
  return outside.assets.map((a) => ({
    attachmentId: a.attachmentId,
    name: a.name,
    contentType: a.contentType,
    size: a.size,
    outsideAssetId: a.id,
    outsideRoundId: outside.id,
  }));
}

// A reviewer's state on one file: approved ✓ · feedback (asked for changes on it) · pending (their round is
// open) · locked (the outside reviewer waits for the team, sequential order) · waiting (not sent to them
// for this file yet) · answered (answered with changes, but nothing pinned on this file).
export type FileChip = "approved" | "feedback" | "pending" | "locked" | "waiting" | "answered";

// The team's chip for a file: the latest team round that holds it.
export function teamFileChip(
  rounds: readonly Pick<ApprovalRound, "status" | "attachmentIds" | "requests">[],
  file: { attachmentId: string; name: string },
  roundFileNames: (round: Pick<ApprovalRound, "attachmentIds">) => string[],
): FileChip {
  const round = rounds.find((r) => r.attachmentIds.includes(file.attachmentId)) ?? rounds[0] ?? null;
  if (!round) return "waiting";
  if (round.status === "pending") return "pending";
  if (round.status === "withdrawn") return "waiting";
  const names = roundFileNames(round);
  let sawLine = false;
  let feedback = false;
  let approved = false;
  for (const request of round.requests) {
    if (request.status !== "approved" && request.status !== "changes_requested" && request.status !== "rejected") continue;
    const line = request.decisionNote ? parseDecisionNote(request.decisionNote, names).files.find((f) => f.name === file.name) : undefined;
    if (line) {
      sawLine = true;
      if (line.approved) approved = true;
      else feedback = true;
    }
  }
  if (feedback) return "feedback";
  if (sawLine && approved) return "approved";
  if (round.status === "approved") return "approved";
  return "feedback";
}

// The outside reviewer's chip for a file, given the outside step's state on the track.
export function outsideFileChip(
  rounds: readonly Pick<TaskReviewRound, "id" | "status" | "assets" | "pins">[],
  file: { attachmentId: string },
  stepState: TrackState | null,
): FileChip | null {
  if (stepState === null) return null;
  if (stepState === "locked") return "locked";
  const round = rounds.find((r) => r.assets.some((a) => a.attachmentId === file.attachmentId));
  if (!round) return "waiting";
  if (round.status === "pending") return "pending";
  if (round.status === "approved") return "approved";
  if (round.status === "changes_requested") {
    const asset = round.assets.find((a) => a.attachmentId === file.attachmentId);
    return asset && round.pins.some((p) => p.assetId === asset.id) ? "feedback" : "answered";
  }
  return "waiting";
}

export type FileComment = {
  key: string;
  // "comment": a teammate's comment posted from the Review tab's box ("<file name>: …" in the task's comments).
  role: "team" | "outside" | "comment";
  // Team notes are numbered 1, 2, 3 on this file (oldest first); pins (outside, and the team's since batch 47)
  // keep their own numbers.
  number: number;
  authorId: string | null;
  authorName: string;
  // The round it was said in (null for a comment, which isn't part of a round).
  round: number | null;
  text: string;
  pin: Pick<ReviewPin, "page" | "x" | "y" | "time"> | null;
};

// The task comment the Review tab's box posts for a file (so it reads on its own in the task's comments).
export function fileCommentBody(fileName: string, text: string): string {
  return `${fileName}: ${text}`;
}

// The comments on one file: every team approver's note on it (each decided round, oldest first), the
// outside reviewer's pins on it (each round, oldest first), and the task comments posted for it from the
// Review tab ("<file name>: …", oldest first) — of the comments the pane has loaded (its newest page).
export function fileComments(
  file: { attachmentId: string; name: string },
  teamRounds: readonly Pick<ApprovalRound, "number" | "attachmentIds" | "requests">[],
  outsideRounds: readonly Pick<TaskReviewRound, "id" | "round" | "assets" | "pins" | "recipientName" | "recipientEmail">[],
  options: {
    nameOf: (id: string) => string;
    roundFileNames: (round: Pick<ApprovalRound, "attachmentIds">) => string[];
    comments?: readonly Pick<TaskComment, "id" | "authorId" | "body" | "createdAt" | "deleted">[];
    // Dec 3 batch 47: the team approvers' pins (approval_round_pins). Each pin on this file is its own row with
    // its place on the file; the decision note's line for the same approver and file (their pins joined) is
    // then left out, so nothing shows twice.
    teamPins?: readonly Pick<TeamPin, "id" | "requestId" | "attachmentId" | "authorId" | "number" | "page" | "x" | "y" | "time" | "body">[];
  },
): FileComment[] {
  const team: FileComment[] = [];
  const pinsOnFile = (options.teamPins ?? []).filter((p) => p.attachmentId === file.attachmentId);
  const pinnedRequests = new Set(pinsOnFile.map((p) => p.requestId));
  for (const round of [...teamRounds].sort((a, b) => a.number - b.number)) {
    if (!round.attachmentIds.includes(file.attachmentId)) continue;
    const names = options.roundFileNames(round);
    const decided = round.requests
      .filter((r): r is TaskApproval => r.status === "approved" || r.status === "changes_requested" || r.status === "rejected")
      .sort((a, b) => (a.decidedAt ?? "").localeCompare(b.decidedAt ?? ""));
    for (const request of decided) {
      for (const pin of pinsOnFile.filter((p) => p.requestId === request.id).sort((a, b) => a.number - b.number)) {
        team.push({
          key: teamPinKey(pin.id),
          role: "team",
          number: pin.number,
          authorId: pin.authorId,
          authorName: options.nameOf(pin.authorId),
          round: round.number,
          text: pin.body,
          pin: { page: pin.page, x: pin.x, y: pin.y, time: pin.time },
        });
      }
      if (pinnedRequests.has(request.id)) continue;
      const line = request.decisionNote ? parseDecisionNote(request.decisionNote, names).files.find((f) => f.name === file.name) : undefined;
      if (!line || line.approved || !line.text.trim()) continue;
      team.push({
        key: `team:${request.id}`,
        role: "team",
        number: team.length + 1,
        authorId: request.approverId,
        authorName: options.nameOf(request.approverId),
        round: round.number,
        text: line.text.trim(),
        pin: null,
      });
    }
  }
  const outside: FileComment[] = [];
  for (const round of [...outsideRounds].sort((a, b) => a.round - b.round)) {
    const asset = round.assets.find((a) => a.attachmentId === file.attachmentId);
    if (!asset) continue;
    const reviewer = round.recipientName?.trim() || round.recipientEmail;
    for (const pin of round.pins.filter((p) => p.assetId === asset.id)) {
      outside.push({
        key: outsidePinKey(round.id, pin.number),
        role: "outside",
        number: pin.number,
        authorId: null,
        authorName: reviewer,
        round: round.round,
        text: pin.body,
        pin: { page: pin.page, x: pin.x, y: pin.y, time: pin.time },
      });
    }
  }
  const prefix = fileCommentBody(file.name, "");
  const posted: FileComment[] = [];
  for (const comment of [...(options.comments ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (comment.deleted || !comment.authorId || !comment.body.startsWith(prefix)) continue;
    const text = comment.body.slice(prefix.length).trim();
    if (!text) continue;
    posted.push({
      key: `comment:${comment.id}`,
      role: "comment",
      number: posted.length + 1,
      authorId: comment.authorId,
      authorName: options.nameOf(comment.authorId),
      round: null,
      text,
      pin: null,
    });
  }
  return [...team, ...outside, ...posted];
}

export type RoundTone = "blue" | "amber" | "green" | "red" | "grey";

export type MergedRound = {
  key: string;
  role: "team" | "outside";
  number: number;
  sentAt: string;
  sentBy: string | null;
  fileCount: number;
  // "Waiting on Avi", "Changes requested by Avi", "Approved by Sarah", …
  status: string;
  tone: RoundTone;
  // The round being decided now (a filled chip).
  open: boolean;
};

function joinNames(names: string[], word: "and" | "or"): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} ${word} ${names[names.length - 1]}`;
}

// The team's rounds and the outside reviewer's rounds in one list, newest first.
export function mergeReviewRounds(
  teamRounds: readonly ApprovalRound[],
  outsideRounds: readonly Pick<TaskReviewRound, "id" | "round" | "status" | "createdAt" | "senderId" | "assets" | "recipientName" | "recipientEmail">[],
  nameOf: (id: string) => string,
): MergedRound[] {
  const first = (name: string) => name.trim().split(/\s+/)[0] || name;
  const team: MergedRound[] = teamRounds.map((r) => {
    const by = (status: TaskApproval["status"]) => r.requests.filter((q) => q.status === status).map((q) => first(nameOf(q.approverId)));
    let status: string;
    let tone: RoundTone;
    if (r.status === "pending") {
      const waiting = by("pending");
      status = waiting.length ? `Waiting on ${joinNames(waiting, r.mode === "all" ? "and" : "or")}` : "Waiting for approval";
      tone = "blue";
    } else if (r.status === "approved") {
      const who = by("approved");
      status = who.length ? `Approved by ${joinNames(who, "and")}` : "Approved";
      tone = "green";
    } else if (r.status === "changes_requested") {
      const who = by("changes_requested");
      status = who.length ? `Changes requested by ${joinNames(who, "and")}` : "Changes requested";
      tone = "amber";
    } else if (r.status === "rejected") {
      const who = by("rejected");
      status = who.length ? `Rejected by ${joinNames(who, "and")}` : "Rejected";
      tone = "red";
    } else {
      status = r.closedReason === "outside_changes" ? "Ended: outside reviewer asked for changes" : "Withdrawn";
      tone = "grey";
    }
    return {
      key: `team:${r.id}`,
      role: "team",
      number: r.number,
      sentAt: r.sentAt,
      sentBy: r.sentBy,
      fileCount: r.attachmentIds.length,
      status,
      tone,
      open: r.status === "pending",
    };
  });
  const outside: MergedRound[] = outsideRounds.map((r) => {
    const reviewer = first(r.recipientName?.trim() || r.recipientEmail.split("@")[0]);
    const status =
      r.status === "pending"
        ? `Waiting on ${reviewer}`
        : r.status === "approved"
          ? `Approved by ${reviewer}`
          : r.status === "changes_requested"
            ? `Changes requested by ${reviewer}`
            : r.status === "superseded"
              ? "Replaced by a newer round"
              : "Withdrawn";
    const tone: RoundTone = r.status === "pending" ? "amber" : r.status === "approved" ? "green" : r.status === "changes_requested" ? "amber" : "grey";
    return {
      key: `outside:${r.id}`,
      role: "outside",
      number: r.round,
      sentAt: r.createdAt,
      sentBy: r.senderId,
      fileCount: r.assets.length,
      status,
      tone,
      open: r.status === "pending",
    };
  });
  return [...team, ...outside].sort((a, b) => b.sentAt.localeCompare(a.sentAt) || (a.role === "team" ? -1 : 1));
}

// The next / previous file index for ← / →, wrapping.
export function stepFile(index: number, count: number, delta: 1 | -1): number {
  if (count <= 0) return 0;
  return (index + delta + count) % count;
}

// --- Nov 29 batch 46: the Review tab cleanup (docs/design/review-tab/) --------------------------------------
// Avi: the status was said three times (a reviewer card, the rounds list, a pill), the comment box sat in the
// middle, and the reviewer's comments were buried under the image. Now: one status line that says what
// happens next and who acts (with one main button), the feedback first next to a smaller preview, and the
// files and rounds as collapsed history below.

// A stored name made only of a hash ("10dd4d1d892e0cdb4f….png", a bare uuid) or with the storage's
// "<uuid>-" prefix still on it. The real name is shown instead: what follows the prefix, else a plain
// label by kind ("Image 1 · PNG") with the stored name kept for the tooltip.
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const STORAGE_PREFIX = new RegExp(`^${UUID}-(.+)$`, "i");
const HASH_BASE = new RegExp(`^(?:${UUID}|[0-9a-f]{12,}|[0-9a-f-]{24,})$`, "i");

export type ReviewFileLabel = {
  // What the tab shows.
  label: string;
  // The name as stored, when it differs from the label (a tooltip / screen-reader hint); else null.
  stored: string | null;
};

function kindWord(name: string, contentType: string | null): string {
  const type = (contentType ?? "").toLowerCase();
  const ext = name.match(/\.([A-Za-z0-9]{1,6})$/)?.[1]?.toLowerCase() ?? "";
  if (type.startsWith("image/") || ["png", "jpg", "jpeg", "gif", "webp", "heic", "svg"].includes(ext)) return "Image";
  if (type.startsWith("video/") || ["mp4", "mov", "webm", "m4v"].includes(ext)) return "Video";
  if (type === "application/pdf" || ext === "pdf") return "PDF";
  return "File";
}

export function reviewFileLabel(name: string, index: number, contentType: string | null = null): ReviewFileLabel {
  const trimmed = name.trim();
  const prefixed = trimmed.match(STORAGE_PREFIX);
  const candidate = prefixed ? prefixed[1] : trimmed;
  const ext = candidate.match(/\.([A-Za-z0-9]{1,6})$/)?.[1] ?? "";
  const base = ext ? candidate.slice(0, -(ext.length + 1)) : candidate;
  // A hash has at least one letter a–f: digits-only names (timestamps, invoice numbers) are real names.
  if (base && !(HASH_BASE.test(base) && /[a-f]/i.test(base))) {
    return { label: candidate, stored: candidate === trimmed ? null : trimmed };
  }
  const word = kindWord(candidate, contentType);
  const suffix = ext && word !== "PDF" ? ` · ${ext.toUpperCase()}` : "";
  return { label: `${word} ${index + 1}${suffix}`, stored: trimmed || null };
}

// The reviewer feedback first (the newest round's on top, each round in its own order), then the
// teammates' comments posted from the tab (oldest first, like a thread). Numbers stay as they were, so a
// pin's number always matches its comment.
export function feedbackFirst<T extends Pick<FileComment, "role" | "round">>(comments: readonly T[]): T[] {
  const feedback = comments
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => c.role !== "comment")
    .sort((a, b) => (b.c.round ?? 0) - (a.c.round ?? 0) || a.i - b.i)
    .map(({ c }) => c);
  return [...feedback, ...comments.filter((c) => c.role === "comment")];
}

// The one status line at the top of the tab: what happens next, who acts, and the one main action.
export type NextStepAction =
  // The viewer decides now: their per-file review is right below.
  | { kind: "review"; label: string }
  // The outside review goes out from here (the Send review check screen, which also uploads files).
  | { kind: "send_outside"; label: string }
  // The team round goes out (again) from the Team approver block on the Task tab (Ready for approval,
  // which also uploads files).
  | { kind: "team_send"; label: string }
  // The approval setup (choose the approvers), from the Team approver block.
  | { kind: "team_setup"; label: string }
  // Something only a block on the Task tab does (mark the feedback read, retry the outside reviewer's email,
  // decide a round without files with its Approve / Request changes / Reject).
  | { kind: "open_block"; role: "team" | "outside"; label: string };

export type NextStep = {
  // Whose step the line is about: the team (blue), the outside reviewer (amber), the work (the assignee),
  // or done.
  role: "team" | "outside" | "work" | "done";
  tone: "blue" | "amber" | "green" | "red" | "grey";
  // "Tester asked for changes. Upload a new version and send round 2."
  text: string;
  action: NextStepAction | null;
};

export type NextStepFacts = {
  // The viewer has an open decision on the latest team round.
  myDecision: boolean;
  // The viewer may send the outside review now (reviewSendGate).
  canSendOutside: boolean;
  // The viewer may act on the approval (an Editor, or the assignee while Commenter+: canActOnApproval).
  canActOnApproval: boolean;
  // The viewer may choose the approvers (an Editor, the task not completed): the setup's own gate.
  canChangeApprovers: boolean;
  // The team round's changes / rejection is waiting to be marked read.
  paused: boolean;
  // First names of the approvers who asked for changes / rejected on the latest team round.
  teamDeciders: string[];
  // First name of the task's assignee, or null.
  assigneeName: string | null;
  // Files in the viewer's open team round (0 = a round with only text).
  fileCount: number;
  // Dec 3 batch 47 (note 6b): the viewer sent the open team round, so they wait like everyone else (they
  // never decide on it; their notes go in as comments).
  sentByMe?: boolean;
};

function andNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function filesWord(n: number): string {
  return n === 1 ? "the file" : `${n} files`;
}

const EMAIL_FAILED = "The email didn’t go out";

// Mirrors the step track (approvalTrack): reads its states, never decides anything the database decides.
export function reviewNextStep(
  track: Pick<ApprovalTrack, "kind" | "order" | "round" | "steps">,
  facts: NextStepFacts,
): NextStep {
  const step = (role: string) => track.steps.find((s) => s.role === role) ?? null;
  const team = step("team");
  const outside = step("outside");
  const done = step("done");
  const nextRound = (track.round ?? 0) + 1;
  const outsideFirst = outside?.outside ? (outside.outside.name?.trim().split(/\s+/)[0] || outside.outside.email.split("@")[0]) : "The outside reviewer";
  const assignee = facts.assigneeName ?? "The assignee";

  if (done?.state === "done") {
    return {
      role: "done",
      tone: "green",
      text: done.status === "Completed" ? "Done. The task is complete." : `Approved${team && outside ? " by everyone" : ""}. Nothing left to review.`,
      action: null,
    };
  }

  // Someone asked for changes: the work goes back to the assignee for a new version.
  if (outside?.state === "changes") {
    const act = track.kind === "outside" ? facts.canSendOutside : facts.canActOnApproval;
    return {
      role: "outside",
      tone: "amber",
      text: act
        ? `${outsideFirst} asked for changes. Upload a new version and send round ${nextRound}.`
        : `${outsideFirst} asked for changes. ${assignee} uploads a new version next.`,
      action: act
        ? track.kind === "outside"
          ? { kind: "send_outside", label: "Upload new version" }
          : { kind: "team_send", label: "Upload new version" }
        : null,
    };
  }
  if (team && (team.state === "changes" || team.state === "rejected")) {
    const who = facts.teamDeciders.length ? andNames(facts.teamDeciders) : "The team";
    const verb = team.state === "rejected" ? "rejected this round" : "asked for changes";
    if (facts.canActOnApproval && facts.paused) {
      return { role: "team", tone: team.state === "rejected" ? "red" : "blue", text: `${who} ${verb}. Read the feedback, then upload a new version.`, action: { kind: "open_block", role: "team", label: "Mark feedback read" } };
    }
    return {
      role: "team",
      tone: team.state === "rejected" ? "red" : "blue",
      text: facts.canActOnApproval ? `${who} ${verb}. Upload a new version and send round ${nextRound}.` : `${who} ${verb}. ${assignee} uploads a new version next.`,
      action: facts.canActOnApproval ? { kind: "team_send", label: "Upload new version" } : null,
    };
  }

  // The outside reviewer's email didn't go out (in the parallel order too, while the team reviews).
  const outsideWaiting = outside?.state === "current" && Boolean(outside.sentAt);
  if (outsideWaiting && outside?.status === EMAIL_FAILED) {
    return {
      role: "outside",
      tone: "red",
      text: `The email to ${outsideFirst} didn’t go out.${facts.canSendOutside ? " Retry it, or copy the review link." : ""}`,
      action: facts.canSendOutside ? { kind: "open_block", role: "outside", label: "Retry email" } : null,
    };
  }

  // The viewer's turn.
  if (facts.myDecision) {
    return facts.fileCount > 0
      ? { role: "team", tone: "blue", text: `Your turn: review ${filesWord(facts.fileCount)} and approve or ask for changes.`, action: { kind: "review", label: "Review the files" } }
      : { role: "team", tone: "blue", text: "Your turn: approve or ask for changes.", action: { kind: "open_block", role: "team", label: "Decide" } };
  }

  // Ready to send to the outside reviewer: after the team (sequential), or skipped when the team round went
  // out, or withdrawn while it's open (parallel; it can still go while the round is open).
  const outsideWithdrawnInRound = track.order === "parallel" && team?.state === "current" && outside?.state === "waiting";
  const outsideSendable = (outside?.state === "current" && !outside.sentAt) || outsideWithdrawnInRound;
  if (outsideSendable && facts.canSendOutside) {
    const lead = team?.state === "done"
      ? "The team approved. "
      : outsideWithdrawnInRound
        ? `${outside?.status ?? "Withdrawn"}. `
        : team?.state === "current"
          ? `${outsideFirst} hasn’t been sent this round yet. `
          : "";
    return { role: "outside", tone: "amber", text: `${lead}Send it to ${outsideFirst} to review.`, action: { kind: "send_outside", label: `Send to ${outsideFirst}` } };
  }

  if (team?.state === "current") {
    const teamText = team.status.replace(/^Waiting on /, "");
    // Dec 3 batch 47 (note 6b): whoever sent the round waits too, and is told it's theirs.
    const sent = facts.sentByMe && track.round ? `You sent round ${track.round}. ` : "";
    if (track.order === "parallel" && outsideWaiting) {
      return { role: "team", tone: "blue", text: `${sent}Waiting on ${teamText} and ${outsideFirst} to review.`, action: null };
    }
    const after = outside?.state === "locked" ? ` ${outsideFirst} gets it after that.` : "";
    const waiting = team.status.startsWith("Waiting on ") ? `Waiting on ${teamText} to approve.${after}` : `${team.status}.${after}`;
    return { role: "team", tone: "blue", text: `${sent}${waiting}`, action: null };
  }
  if (outsideWaiting) {
    return { role: "outside", tone: "amber", text: `Waiting on ${outsideFirst} to review.`, action: null };
  }
  if (outsideSendable) {
    return { role: "outside", tone: "amber", text: `${team?.state === "done" ? "The team approved. " : ""}It goes to ${outsideFirst} next.`, action: null };
  }
  // The outside round was withdrawn or replaced: an outside-only task, or after the team approved.
  if (outside?.state === "waiting" && (track.kind === "outside" || team?.state === "done")) {
    return {
      role: "outside",
      tone: "grey",
      text: facts.canSendOutside ? `${outside.status}.` : `${outside.status}. It goes to ${outsideFirst} again once it’s re-sent.`,
      action: facts.canSendOutside ? { kind: "send_outside", label: track.kind === "outside" ? `Send round ${nextRound}` : `Send to ${outsideFirst}` } : null,
    };
  }
  if (team && team.state === "waiting") {
    if (!team.personIds.length) {
      return facts.canChangeApprovers
        ? { role: "team", tone: "grey", text: "Nobody approves this yet. Choose the approvers to finish the setup.", action: { kind: "team_setup", label: "Finish setup" } }
        : { role: "team", tone: "grey", text: "Nobody approves this yet. Ask an Editor to choose the approvers.", action: null };
    }
    const before = track.round ? `Round ${track.round} was withdrawn.` : "Not sent for approval yet.";
    return {
      role: "work",
      tone: "grey",
      text: facts.canActOnApproval ? `${before}${track.round ? " Send it again when it’s ready." : ""}` : `${before} ${assignee} sends it when it’s ready.`,
      action: facts.canActOnApproval ? { kind: "team_send", label: track.round ? `Send round ${nextRound}` : "Send for approval" } : null,
    };
  }
  return { role: "work", tone: "grey", text: "Nothing to review right now.", action: null };
}

// --- Pins and their comments light up together ----------------------------------------------------------
// One key for an outside reviewer's pin on the file and for its comment in the list (fileComments), so
// clicking either finds the other.
export function outsidePinKey(roundId: string, pinNumber: number): string {
  return `outside:${roundId}:${pinNumber}`;
}

// Dec 3 batch 47: the same for a team approver's saved pin.
export function teamPinKey(pinId: string): string {
  return `teampin:${pinId}`;
}

export type ReviewHighlight = { key: string; from: "pin" | "comment" } | null;

// Clicking a pin or a comment highlights the pair; clicking the highlighted one again lets go (so does Esc).
export function toggleHighlight(current: ReviewHighlight, key: string, from: "pin" | "comment"): ReviewHighlight {
  return current?.key === key ? null : { key, from };
}

// The comments that have a pin on the shown file (only those are clickable to show their pin).
export function pinnedCommentKeys(comments: readonly Pick<FileComment, "key">[], pinKeys: readonly string[]): Set<string> {
  const pins = new Set(pinKeys);
  return new Set(comments.filter((c) => pins.has(c.key)).map((c) => c.key));
}
