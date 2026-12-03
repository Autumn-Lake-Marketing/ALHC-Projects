// Nov 2 notes (batch 15, 114): the approver's review inside the task — the requester review page's
// per-file rules (review-portal.ts) for an approval round's files: each file is Approved or Has
// feedback (a note on that file), Submit waits until every file is reviewed, and the answer is derived
// (all approved → Approve; any feedback → Request changes). The decision goes through decide_approval
// (approver only, Commenter+, pending only), with each file's outcome written into its note.
import type { ApproverPinInput } from "./api/approvals/model";
import type { CommentRefs } from "./api/comments/model";
import type { ApprovalRound, TaskAttachment, TaskMembership } from "./api/task-pane/model";
import { fieldChips, repeatedSharedFieldIds, type FieldChip, type FieldDef, type FieldType } from "./fields";
import { isApproverAdded } from "./notifications";
import { derivedDecision, fileStatus, type FileReviews } from "./review-portal";
import type { ReviewFile } from "./review-checks";
import type { Json } from "./supabase/database.types";

export const MAX_DECISION_NOTE = 2000;

// The round's files the task still has, in the order they were sent.
export function approverReviewFiles(round: Pick<ApprovalRound, "attachmentIds">, attachments: readonly TaskAttachment[]): ReviewFile[] {
  const byId = new Map(attachments.map((a) => [a.id, a] as const));
  return round.attachmentIds.flatMap((id) => {
    const a = byId.get(id);
    return a ? [{ id, name: a.fileName, contentType: a.contentType, size: a.sizeBytes }] : [];
  });
}

const state = (files: FileReviews) => ({ pins: [], files });

export function approverFileStatus(fileId: string, files: FileReviews) {
  return fileStatus(fileId, state(files));
}

export function approverDecision(assets: ReviewFile[], files: FileReviews) {
  return derivedDecision(assets, state(files));
}

// The decision's note: each file's outcome, then the overall note. Cut to what decide_approval keeps.
export function approverDecisionNote(assets: ReviewFile[], files: FileReviews, overall: string): string {
  const lines = assets.map((a) => {
    const note = files[a.id]?.note.trim();
    return note ? `✗ ${a.name}: ${note}` : `✓ ${a.name}: approved`;
  });
  const text = [lines.join("\n"), overall.trim()].filter(Boolean).join("\n\n");
  return text.length > MAX_DECISION_NOTE ? `${text.slice(0, MAX_DECISION_NOTE - 1)}…` : text;
}

// This browser keeps the approver's progress per request, so closing the task doesn't lose it.
export function approverReviewStorageKey(requestId: string): string {
  return `alhc.approver-review.${requestId}`;
}

export function approverReviewHref(taskId: string): string {
  return `/approve/${taskId}`;
}

// Nov 5 note 164: an Inbox approval item (a request, a resubmission, or a due / overdue reminder) the
// viewer still has to decide goes straight to the review page — the card itself and its "Open review"
// button — never just the task. No Approve / Request changes / Reject there (note 159). A request already
// decided or cancelled, or one for someone else, opens the task as before. An item whose request couldn't
// be read (an older item without approval_id) still goes to the review page, which sends an older request
// without a round to its task and otherwise says there's nothing to review.
export type InboxApprovalItem = {
  kind: string;
  taskId: string | null;
  approval: { status: string; approverId: string } | null;
  // Dec 3 batch 47: a "made you an approver" item (data.event = approver_added) has no round yet: it opens the task.
  data?: Json;
};

export function inboxReviewHref(item: InboxApprovalItem, memberId: string): string | null {
  if (item.kind !== "approval_requested" || !item.taskId) return null;
  if (item.data !== undefined && isApproverAdded({ kind: item.kind, data: item.data })) return null;
  if (item.approval && (item.approval.approverId !== memberId || item.approval.status !== "pending")) return null;
  return approverReviewHref(item.taskId);
}

// Nov 8 note 167: what the approval review page shows about the task besides the files. Built from the
// task the viewer can already read (getTaskDetail / task_pane_rows). Comments, activity, and followers
// are not part of it — the page never sends them to the panel.
export const REVIEW_DETAIL_FIELD_LIMIT = 6;

const EMPTY_REFS: CommentRefs = { tasks: {}, projects: {} };

export type ReviewTaskDetails = {
  title: string;
  notes: string | null;
  dueOn: string | null;
  completed: boolean;
  assigneeId: string | null;
  // Projects of the task the viewer can read, in the stable order (the pane's memberships). None = private.
  projects: { id: string; name: string }[];
  sections: { projectId: string; sectionId: string | null; sections: { id: string; name: string }[] }[];
  fields: FieldDef[];
  fieldValues: Record<string, Json>;
  // Names of tasks and projects the description links to, already limited to what the viewer can open.
  refs: CommentRefs;
  // The task's files by id and name, so a name that mentions one can chip it. Nothing else about them.
  files: { id: string; name: string; contentType: string | null }[];
};

export function reviewTaskDetails(task: {
  title: string;
  notes: string | null;
  dueOn: string | null;
  completedAt: string | null;
  assigneeId: string | null;
  memberships: Pick<TaskMembership, "projectId" | "projectName" | "sectionId" | "sections">[];
  fields: FieldDef[];
  fieldValues: Record<string, Json>;
  commentRefs?: CommentRefs;
  attachments: Pick<TaskAttachment, "id" | "fileName" | "contentType">[];
}): ReviewTaskDetails {
  return {
    title: task.title,
    notes: task.notes,
    dueOn: task.dueOn,
    completed: task.completedAt !== null,
    assigneeId: task.assigneeId,
    projects: task.memberships.map((m) => ({ id: m.projectId, name: m.projectName })),
    sections: task.memberships.map((m) => ({
      projectId: m.projectId,
      sectionId: m.sectionId,
      sections: m.sections,
    })),
    fields: task.fields,
    fieldValues: task.fieldValues,
    refs: task.commentRefs ?? EMPTY_REFS,
    files: task.attachments.map((a) => ({ id: a.id, name: a.fileName, contentType: a.contentType })),
  };
}

// The collapsed line's project: the ones the viewer can open, or Private when the task has none.
export function reviewDetailProjectLabel(names: readonly string[]): string {
  if (names.length === 0) return "Private";
  if (names.length === 1) return names[0];
  return `${names[0]} +${names.length - 1}`;
}

export type ReviewDetailField = {
  id: string;
  name: string;
  fieldType: FieldType;
  boundToSections: boolean;
  chips: FieldChip[];
};

// Fields worth a line on the review page: a shared field once, pinned (Show in List and Board) ones
// first, then the rest by their order, and only when they have something to read. Capped so the files
// stay the page. A person the caller can't name is left out (no id in their place).
export function reviewDetailFields(
  details: Pick<ReviewTaskDetails, "fields" | "fieldValues" | "sections">,
  personName: (id: string) => string | null,
): { shown: ReviewDetailField[]; hidden: number } {
  // Keep the placement shown in views when a shared field is on the task more than once.
  const repeated = repeatedSharedFieldIds(details.fields, details.fieldValues, (field) => (field.showInViews ? 0 : 1));
  const ranked = details.fields
    .filter((field) => !repeated.has(field.id))
    .sort(
      (a, b) => Number(b.showInViews) - Number(a.showInViews) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
    );
  const valued: ReviewDetailField[] = [];
  for (const field of ranked) {
    const membership = details.sections.find((s) => s.projectId === field.projectId);
    const sectionName = field.boundToSections
      ? (membership?.sections.find((s) => s.id === membership.sectionId)?.name ?? null)
      : null;
    const chips = fieldChips(field, field.boundToSections ? null : details.fieldValues[field.id], {
      personName,
      sectionName,
    });
    if (chips.length === 0) continue;
    valued.push({
      id: field.id,
      name: field.name,
      fieldType: field.fieldType,
      boundToSections: field.boundToSections,
      chips,
    });
  }
  return {
    shown: valued.slice(0, REVIEW_DETAIL_FIELD_LIMIT),
    hidden: Math.max(0, valued.length - REVIEW_DETAIL_FIELD_LIMIT),
  };
}

export function parseStoredReview(raw: string | null): { files: FileReviews; overall: string } {
  try {
    const value = raw ? (JSON.parse(raw) as { files?: unknown; overall?: unknown }) : null;
    const files: FileReviews = {};
    if (value && value.files && typeof value.files === "object") {
      for (const [id, v] of Object.entries(value.files as Record<string, unknown>)) {
        const f = v as { approved?: unknown; note?: unknown };
        files[id] = { approved: f.approved === true, note: typeof f.note === "string" ? f.note.slice(0, 1000) : "" };
      }
    }
    return { files, overall: typeof value?.overall === "string" ? value.overall.slice(0, 1000) : "" };
  } catch {
    return { files: {}, overall: "" };
  }
}

// --- Dec 3 batch 47 (Avi's notes 5 and 8): one decision panel ---------------------------------------------
// The team approver no longer approves file by file. One decision (Approve or Request changes), one optional
// message (the note to the assignee), and comments on a file are pins on that file (a point on an image or a
// PDF page, a moment of a video). The pins are saved with the decision (submit_approval_review); the note keeps
// the same "✓ / ✗ name: …" lines older rounds have, so the pills, chips, and history read it as before:
// Approve lists every file as approved; Request changes lists only the files with pins (their comments joined).

export type PanelChoice = "approved" | "changes_requested";

export type DraftPin = {
  key: string;
  attachmentId: string;
  page: number | null;
  x: number | null;
  y: number | null;
  time: number | null;
  body: string;
};

export type ApproverDraft = { v: 2; choice: PanelChoice | null; message: string; pins: DraftPin[] };

export const EMPTY_DRAFT: ApproverDraft = { v: 2, choice: null, message: "", pins: [] };
export const MAX_PANEL_MESSAGE = 1000;
export const MAX_DRAFT_PIN_TEXT = 1000;
export const MAX_DRAFT_PINS = 50;

const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, " ").trim();

function cutNote(text: string): string {
  return text.length > MAX_DECISION_NOTE ? `${text.slice(0, MAX_DECISION_NOTE - 1)}…` : text;
}

// The shortest a file line is cut to before it's left to the "…and N more" line instead.
const MIN_CUT_LINE = 24;

// The file lines, cut to fit `budget` characters: whole lines while they fit, then the next one cut short with
// "…", then "…and N more pins" (or files) for the rest. The full pin text stays in approval_round_pins.
function fitFileLines(lines: readonly { text: string; count: number }[], budget: number, unit: string): string {
  const full = lines.map((l) => l.text).join("\n");
  if (full.length <= budget) return full;
  const more = (n: number) => (n > 0 ? `…and ${n} more ${n === 1 ? unit : `${unit}s`}` : "");
  const out: string[] = [];
  let used = 0;
  const room = () => budget - used - (out.length ? 1 : 0);
  for (let i = 0; i < lines.length; i++) {
    const afterLine = more(lines.slice(i + 1).reduce((n, l) => n + l.count, 0));
    const tail = afterLine ? afterLine.length + 1 : 0;
    const line = lines[i].text;
    if (line.length + tail <= room()) {
      used += (out.length ? 1 : 0) + line.length;
      out.push(line);
      continue;
    }
    const cutTo = room() - tail;
    if (cutTo >= MIN_CUT_LINE) {
      out.push(`${line.slice(0, cutTo - 1)}…`);
      if (afterLine) out.push(afterLine);
    } else {
      const rest = more(lines.slice(i).reduce((n, l) => n + l.count, 0));
      if (rest && rest.length <= room()) out.push(rest);
    }
    break;
  }
  return out.join("\n");
}

// The decision's note (what decide_approval keeps and the pills read). The approver's message is always kept
// whole (its own box limits it); only the file lines are cut so the note fits.
export function approverPanelNote(assets: readonly ReviewFile[], choice: PanelChoice, pins: readonly DraftPin[], message: string): string {
  const lines =
    choice === "approved"
      ? assets.map((a) => ({ text: `✓ ${a.name}: approved`, count: 1 }))
      : assets.flatMap((a) => {
          const bodies = pins.filter((p) => p.attachmentId === a.id).map((p) => oneLine(p.body)).filter(Boolean);
          return bodies.length ? [{ text: `✗ ${a.name}: ${bodies.join(" · ")}`, count: bodies.length }] : [];
        });
  const text = cutNote(message.trim());
  const budget = MAX_DECISION_NOTE - (text ? text.length + 2 : 0);
  const fileLines = budget > 0 ? fitFileLines(lines, budget, choice === "approved" ? "file" : "pin") : "";
  return [fileLines, text].filter(Boolean).join("\n\n");
}

// Why Submit can't go yet (null = it can).
export function approverPanelProblem(assets: readonly ReviewFile[], draft: ApproverDraft): string | null {
  if (assets.length === 0) return "The files of this review aren’t available any more.";
  const blank = draft.pins.findIndex((p) => !p.body.trim());
  if (blank >= 0) return `Pin ${blank + 1} has no comment yet. Write one, or remove the pin.`;
  if (!draft.choice) return "Choose Approve or Request changes.";
  if (draft.choice === "changes_requested" && !draft.message.trim() && draft.pins.length === 0) {
    return "Say what needs to change, or pin a comment on a file.";
  }
  return null;
}

const countOf = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

// The confirm before sending.
export function approverPanelConfirm(assets: readonly ReviewFile[], draft: ApproverDraft): { title: string; message: string; confirmLabel: string } {
  const pinnedFiles = new Set(draft.pins.map((p) => p.attachmentId)).size;
  const hasMessage = draft.message.trim().length > 0;
  if (draft.choice === "approved") {
    const title = assets.length === 1 ? "Approve this file?" : `Approve all ${assets.length} files?`;
    const extra = draft.pins.length
      ? ` Your ${countOf(draft.pins.length, "comment")} ${draft.pins.length === 1 ? "goes" : "go"} with it as notes.`
      : "";
    return { title, message: `The assignee is told it’s approved.${extra}`, confirmLabel: "Approve" };
  }
  const parts: string[] = [];
  if (draft.pins.length) parts.push(`${countOf(draft.pins.length, "comment")} on ${countOf(pinnedFiles, "file")}`);
  if (hasMessage) parts.push(parts.length ? "a message" : "your message");
  return {
    title: "Request changes?",
    message: `It goes back to the assignee with ${parts.join(" and ") || "your message"}.`,
    confirmLabel: "Request changes",
  };
}

const finite = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);

// The panel's draft, kept in this browser per request. Older drafts (approve each file, a note per file, a
// note for the assignee) move into the message; per-file approvals are dropped (Approve covers every file).
export function parseStoredDraft(raw: string | null, assets: readonly Pick<ReviewFile, "id" | "name">[]): ApproverDraft {
  let value: unknown;
  try {
    value = raw ? JSON.parse(raw) : null;
  } catch {
    return EMPTY_DRAFT;
  }
  if (!value || typeof value !== "object") return EMPTY_DRAFT;
  const v = value as Record<string, unknown>;
  if (v.v === 2) {
    const choice = v.choice === "approved" || v.choice === "changes_requested" ? v.choice : null;
    const message = typeof v.message === "string" ? v.message.slice(0, MAX_PANEL_MESSAGE) : "";
    const ids = new Set(assets.map((a) => a.id));
    const pins: DraftPin[] = [];
    for (const item of Array.isArray(v.pins) ? v.pins : []) {
      const p = (item ?? {}) as Record<string, unknown>;
      if (typeof p.key !== "string" || typeof p.attachmentId !== "string" || !ids.has(p.attachmentId)) continue;
      const x = finite(p.x);
      const y = finite(p.y);
      const time = finite(p.time);
      if ((x === null) !== (y === null) || (x === null && time === null)) continue;
      const body = typeof p.body === "string" ? p.body.slice(0, MAX_DRAFT_PIN_TEXT) : "";
      pins.push({ key: p.key, attachmentId: p.attachmentId, page: finite(p.page), x, y, time, body });
      if (pins.length >= MAX_DRAFT_PINS) break;
    }
    return { v: 2, choice, message, pins };
  }
  const old = parseStoredReview(raw);
  const notes = assets.flatMap((a) => {
    const note = old.files[a.id]?.note.trim();
    return note ? [`${a.name}: ${note}`] : [];
  });
  const message = [old.overall.trim(), ...notes].filter(Boolean).join("\n").slice(0, MAX_PANEL_MESSAGE);
  return { ...EMPTY_DRAFT, message };
}

// A pin dropped on the file: the first one also picks Request changes when nothing is chosen yet.
export function addDraftPin(draft: ApproverDraft, pin: DraftPin): ApproverDraft {
  if (draft.pins.length >= MAX_DRAFT_PINS) return draft;
  return { ...draft, choice: draft.choice ?? "changes_requested", pins: [...draft.pins, pin] };
}

export function editDraftPin(draft: ApproverDraft, key: string, body: string): ApproverDraft {
  return { ...draft, pins: draft.pins.map((p) => (p.key === key ? { ...p, body: body.slice(0, MAX_DRAFT_PIN_TEXT) } : p)) };
}

export function removeDraftPin(draft: ApproverDraft, key: string): ApproverDraft {
  return { ...draft, pins: draft.pins.filter((p) => p.key !== key) };
}

// A pin's number: its place among all the draft's pins (the order they're saved and numbered in).
export function draftPinNumber(draft: Pick<ApproverDraft, "pins">, key: string): number {
  return draft.pins.findIndex((p) => p.key === key) + 1;
}

export function draftPinsToInput(pins: readonly DraftPin[]): ApproverPinInput[] {
  return pins.map((p) => ({ attachmentId: p.attachmentId, page: p.page, x: p.x, y: p.y, time: p.time, body: p.body.trim() }));
}

// Note 6b: whoever sent the open round for approval can't decide on it (the database refuses too).
export function sentByViewer(round: { status: string; sentBy: string | null } | null | undefined, memberId: string): boolean {
  return Boolean(round && round.status === "pending" && round.sentBy === memberId);
}

// The viewer's open request on the latest round, unless they sent that round.
export function viewerOpenRequest<R extends { approverId: string; status: string }>(
  round: { status: string; sentBy: string | null; requests: readonly R[] } | null | undefined,
  memberId: string,
): R | null {
  if (!round || round.status !== "pending" || round.sentBy === memberId) return null;
  return round.requests.find((r) => r.approverId === memberId && r.status === "pending") ?? null;
}
