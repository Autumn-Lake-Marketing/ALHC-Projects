"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, Download, ExternalLink, FileText, Maximize2, MessageSquare, MessageSquarePlus, Trash2 } from "lucide-react";
import { useConfirm } from "@/components/confirm";
import { Dialog } from "@/components/dialog";
import { TalkButton, DictationInterim } from "@/components/dictation-button";
import { ReviewViewer, type PinPlace, type ViewerPin } from "@/components/review/review-viewer";
import { isTypingTarget } from "@/components/shortcuts/keyboard";
import { useServerAction } from "@/components/toast";
import { submitApprovalReview } from "@/lib/actions/approvals";
import { textareaTarget, useDictation } from "@/lib/dictation";
import {
  EMPTY_DRAFT,
  MAX_PANEL_MESSAGE,
  addDraftPin,
  approverPanelConfirm,
  approverPanelNote,
  approverPanelProblem,
  approverReviewFiles,
  approverReviewHref,
  approverReviewStorageKey,
  draftPinNumber,
  draftPinsToInput,
  editDraftPin,
  parseStoredDraft,
  removeDraftPin,
  type ApproverDraft,
  type DraftPin,
  type PanelChoice,
} from "@alhc/core/approver-review";
import type { ApprovalDecision } from "@alhc/core/api/approvals/model";
import type { ApprovalRound, TaskAttachment } from "@alhc/core/api/task-pane/model";
import { pinPlace, reviewMediaKind, type ReviewFile } from "@alhc/core/review-checks";
import { reviewFileLabel } from "@alhc/core/review-tab";
import { RoleTag } from "./approval-track";

// Dec 3 batch 47 (Avi's notes 5 and 8): the team approver's ONE decision panel. Approve or Request changes,
// one optional message (the note to the assignee), and comments on a file are pins on that file (click the
// file; a video's "Comment at 0:12"). No per-file approve buttons, per-file boxes, or a separate note: one
// Submit (submit_approval_review saves the pins, then decides through decide_approval). Reject stays, with the
// same message. Three places draw it:
//   * "full": /approve/<task> and the Expand dialog. The file (with its pins) on the left, the panel beside it
//     on wide screens (sticky, never over the image), under it on phones (no sticky; the preview is capped).
//   * "panel": the Review tab, which draws the preview itself (with the same draft pins, useApproverDraft).
//   * "compact": the task's Team approver block when there's no Review tab: a small preview and the panel;
//     Expand to pin comments.
// The draft (choice, message, pins) is kept in this browser per request until it's sent.

const cache = new Map<string, ApproverDraft>();
const listeners = new Set<() => void>();

function readDraft(key: string, assets: readonly ReviewFile[]): ApproverDraft {
  let value = cache.get(key);
  if (!value) {
    let raw: string | null = null;
    try {
      raw = typeof window === "undefined" ? null : window.localStorage.getItem(key);
    } catch {
      raw = null;
    }
    value = parseStoredDraft(raw, assets);
    cache.set(key, value);
  }
  return value;
}

function writeDraft(key: string, value: ApproverDraft | null) {
  if (value) cache.set(key, value);
  else cache.delete(key);
  try {
    if (value) window.localStorage.setItem(key, JSON.stringify(value));
    else window.localStorage.removeItem(key);
  } catch {
    // Storage full or blocked: the draft lives only in memory then.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let pinSeq = 0;
function newPinKey() {
  pinSeq += 1;
  return `draft-${Date.now().toString(36)}-${pinSeq}`;
}

// The approver's draft for one request, shared by the panel and whatever draws the file (the Review tab).
export function useApproverDraft(requestId: string, assets: readonly ReviewFile[]) {
  const key = approverReviewStorageKey(requestId);
  const draft = useSyncExternalStore(subscribe, () => readDraft(key, assets), () => EMPTY_DRAFT);
  const update = useCallback(
    (change: (current: ApproverDraft) => ApproverDraft) => writeDraft(key, change(readDraft(key, assets))),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the round's files don't change for a request
    [key],
  );
  const addPin = useCallback(
    (attachmentId: string, place: PinPlace) => {
      const pin: DraftPin = {
        key: newPinKey(),
        attachmentId,
        page: place.page ?? null,
        x: place.x ?? null,
        y: place.y ?? null,
        time: place.time ?? null,
        body: "",
      };
      update((current) => addDraftPin(current, pin));
      // The new pin's box takes the focus, so the comment is typed right away.
      requestAnimationFrame(() => document.getElementById(draftPinInputId(pin.key))?.focus());
      return pin.key;
    },
    [update],
  );
  const clear = useCallback(() => writeDraft(key, null), [key]);
  return { draft, update, addPin, clear };
}

export function draftPinInputId(key: string) {
  return `approver-pin-${key}`;
}

// The draft pins on one file, as the viewer draws them (dashed blue: not sent yet).
export function draftViewerPins(draft: ApproverDraft, attachmentId: string): ViewerPin[] {
  return draft.pins
    .filter((p) => p.attachmentId === attachmentId)
    .map((p) => ({ key: p.key, number: draftPinNumber(draft, p.key), page: p.page, x: p.x, y: p.y, time: p.time, body: p.body, tone: "draft" as const }));
}

export function ApproverReview({
  taskId,
  requestId,
  round,
  attachments,
  variant = "compact",
  onExpand,
  onDone,
  onDecide,
  intro,
  fileId,
  onSelectFile,
  assigneeName,
  hideTag = false,
  activePin: activePinProp,
  onSelectPin,
}: {
  // Nov 2 notes (batch 16, 126): the approval card shows the decision at once.
  onDecide?: (decision: ApprovalDecision, note: string) => void;
  taskId: string;
  requestId: string;
  round: ApprovalRound;
  attachments: readonly TaskAttachment[];
  // "panel" = only the decision (the Review tab draws the preview and says which file is shown through
  // `fileId`; "N comments on other files" asks it to move with `onSelectFile`).
  variant?: "compact" | "full" | "panel";
  fileId?: string;
  onSelectFile?: (fileId: string) => void;
  onExpand?: () => void;
  // After a decision went through (the page goes back to the task, the dialog closes).
  onDone?: (decision: ApprovalDecision) => void;
  // What the review page shows above the file (the task's details, the final text), full width.
  intro?: ReactNode;
  // The assignee's first name, for the message's label ("Message to Ed").
  assigneeName?: string | null;
  // The Review tab draws the "Team approver · You" tag around the panel itself.
  hideTag?: boolean;
  // The Review tab's highlighted pin (a draft pin picked on the file), and picking one in the list.
  activePin?: string | null;
  onSelectPin?: (key: string | null) => void;
}) {
  const assets = approverReviewFiles(round, attachments);
  const { draft, update, addPin, clear } = useApproverDraft(requestId, assets);
  const [index, setIndexState] = useState(0);
  const [localActive, setLocalActive] = useState<string | null>(null);
  const activePin = activePinProp !== undefined ? activePinProp : localActive;
  const selectPin = (key: string | null) => {
    if (onSelectPin) onSelectPin(key);
    else setLocalActive(key);
  };
  if (assets.length === 0) return null;
  const shown = fileId ? assets.findIndex((a) => a.id === fileId) : -1;
  const at = shown >= 0 ? shown : Math.min(index, assets.length - 1);
  const file = assets[at];
  const setIndex = (i: number) => {
    setIndexState(i);
    if (assets[i]) onSelectFile?.(assets[i].id);
  };
  const panel = variant === "panel";
  const compact = variant === "compact";
  const label = (f: ReviewFile, i: number) => reviewFileLabel(f.name, i, f.contentType).label;

  const decision = (
    <DecisionPanel
      requestId={requestId}
      assets={assets}
      file={file}
      fileIndex={at}
      draft={draft}
      update={update}
      clear={clear}
      variant={variant}
      hideTag={hideTag}
      assigneeName={assigneeName ?? null}
      activePin={activePin}
      onSelectPin={selectPin}
      onShowFile={(id) => {
        const i = assets.findIndex((a) => a.id === id);
        if (i >= 0) setIndex(i);
      }}
      onExpand={onExpand}
      onDone={onDone}
      onDecide={onDecide}
    />
  );

  if (panel) return decision;

  const switcher =
    assets.length > 1 ? (
      <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 text-xs text-zinc-500" data-approver-file-switch="">
        <button type="button" aria-label="Previous file" data-tooltip="Previous file" onClick={() => setIndex((at - 1 + assets.length) % assets.length)} className="btn-icon size-7">
          <ChevronLeft className="size-4" aria-hidden />
        </button>
        <span aria-live="polite">
          File {at + 1} of {assets.length}
        </span>
        <button type="button" aria-label="Next file" data-tooltip="Next file" onClick={() => setIndex((at + 1) % assets.length)} className="btn-icon size-7">
          <ChevronRight className="size-4" aria-hidden />
        </button>
      </span>
    ) : null;

  if (compact) {
    return (
      <div data-approver-review="compact" className="mt-2 rounded-[10px] border border-zinc-200 bg-white p-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="min-w-0 truncate text-sm font-medium text-zinc-900" title={file.name}>
            {label(file, at)}
          </h3>
          {switcher}
          <span className={`flex items-center gap-1 ${switcher ? "" : "ml-auto"}`}>
            {onExpand ? (
              <button type="button" onClick={onExpand} className="btn-ghost h-7 px-2 text-xs">
                <Maximize2 className="size-3.5" aria-hidden />
                Expand
              </button>
            ) : null}
            <Link href={approverReviewHref(taskId)} className="btn-ghost h-7 px-2 text-xs">
              <ExternalLink className="size-3.5" aria-hidden />
              Open review page
            </Link>
          </span>
        </div>
        <div className="mt-2 flex h-44 items-center justify-center overflow-hidden rounded-md border border-zinc-200 bg-zinc-50">
          <FilePreview file={file} />
        </div>
        <div className="mt-3">{decision}</div>
      </div>
    );
  }

  // "full": the file on the left, the decision beside it (wide) or under it (narrow). Never on top of it.
  return (
    <div data-approver-review="full" className="flex min-h-0 flex-col gap-3">
      {intro}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start" data-approver-grid="">
        <section className="min-w-0" aria-label="The file" data-approver-file="">
          <div className="mb-2 flex min-w-0 items-center gap-2">
            <h2 className="min-w-0 truncate text-sm font-medium text-zinc-900" title={file.name} data-approver-file-name="">
              {label(file, at)}
            </h2>
            {switcher}
          </div>
          {assets.length > 1 ? (
            <ul className="mb-2 flex gap-1.5 overflow-x-auto pb-1" aria-label="Files to review" data-approver-strip="">
              {assets.map((a, i) => {
                const pinned = draft.pins.filter((p) => p.attachmentId === a.id).length;
                return (
                  <li key={a.id}>
                    <button
                      type="button"
                      onClick={() => setIndex(i)}
                      aria-current={i === at ? "true" : undefined}
                      aria-label={`${label(a, i)}${pinned ? `: ${pinned} ${pinned === 1 ? "comment" : "comments"}` : ""}`}
                      className={`relative flex h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-zinc-50 ${
                        i === at ? "border-accent-500 ring-2 ring-accent-200" : "border-zinc-200 hover:border-zinc-400"
                      }`}
                    >
                      <FilePreview file={a} thumb />
                      {pinned ? (
                        <span aria-hidden className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent-600 px-1 text-[10px] font-semibold text-white">
                          {pinned}
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <div
            className="flex max-h-[45vh] justify-center overflow-auto rounded-[10px] border border-zinc-200 bg-zinc-100 p-3 lg:max-h-[calc(100dvh-12rem)] [&_img]:max-h-[calc(45vh-1.5rem)] lg:[&_img]:max-h-[calc(100dvh-14rem)]"
            data-approver-preview=""
          >
            <div className="my-auto w-full">
              <ReviewViewer
                key={file.id}
                file={{
                  id: file.id,
                  name: file.name,
                  label: label(file, at),
                  contentType: file.contentType,
                  src: `/attachments/${file.id}?media=1`,
                  downloadHref: `/attachments/${file.id}?download`,
                }}
                pins={draftViewerPins(draft, file.id)}
                activePin={activePin}
                onPick={(place) => selectPin(addPin(file.id, place))}
                onSelectPin={(key) => selectPin(activePin === key ? null : key)}
              />
            </div>
          </div>
        </section>
        <aside
          className="min-w-0 lg:sticky lg:top-0 lg:max-h-[calc(100dvh-8rem)] lg:overflow-y-auto"
          aria-label="Your decision"
          data-approver-aside=""
        >
          {decision}
        </aside>
      </div>
    </div>
  );
}

function DecisionPanel({
  requestId,
  assets,
  file,
  fileIndex,
  draft,
  update,
  clear,
  variant,
  hideTag,
  assigneeName,
  activePin,
  onSelectPin,
  onShowFile,
  onExpand,
  onDone,
  onDecide,
}: {
  requestId: string;
  assets: ReviewFile[];
  file: ReviewFile;
  fileIndex: number;
  draft: ApproverDraft;
  update: (change: (current: ApproverDraft) => ApproverDraft) => void;
  clear: () => void;
  variant: "compact" | "full" | "panel";
  hideTag: boolean;
  assigneeName: string | null;
  activePin: string | null;
  onSelectPin: (key: string | null) => void;
  onShowFile: (attachmentId: string) => void;
  onExpand?: () => void;
  onDone?: (decision: ApprovalDecision) => void;
  onDecide?: (decision: ApprovalDecision, note: string) => void;
}) {
  const ids = useId();
  const [pending, run] = useServerAction();
  const confirm = useConfirm();
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const radios = useRef<(HTMLButtonElement | null)[]>([]);
  const problem = approverPanelProblem(assets, draft);
  const canPin = variant !== "compact";
  const filePins = draft.pins.filter((p) => p.attachmentId === file.id);
  const otherPins = draft.pins.filter((p) => p.attachmentId !== file.id);
  const nextPinnedFile = otherPins.length
    ? (assets.slice(fileIndex + 1).find((a) => otherPins.some((p) => p.attachmentId === a.id)) ??
      assets.find((a) => otherPins.some((p) => p.attachmentId === a.id)))
    : undefined;
  const video = reviewMediaKind(file.name, file.contentType) === "video";
  const needsMessage = draft.choice === "changes_requested" && draft.pins.length === 0;
  const to = assigneeName ? `Message to ${assigneeName}` : "Message to the assignee";

  // Talk (dictation) writes into the one message box.
  const latest = useRef(draft.message);
  useEffect(() => {
    latest.current = draft.message;
  }, [draft.message]);
  const talk = useDictation();
  const { attach } = talk;
  useEffect(
    () =>
      attach(
        textareaTarget(
          () => messageRef.current,
          () => latest.current,
          (next) => {
            latest.current = next;
            update((current) => ({ ...current, message: next.slice(0, MAX_PANEL_MESSAGE) }));
          },
        ),
      ),
    [attach, update],
  );

  // Esc lets go of a highlighted draft pin (not while typing; an open dialog handles its own).
  useEffect(() => {
    if (!activePin || variant === "panel") return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isTypingTarget(e.target)) return;
      if (variant === "compact" && document.querySelector('[role="dialog"]:not([data-task-pane]), [role="alertdialog"]')) return;
      e.preventDefault();
      e.stopPropagation();
      onSelectPin(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [activePin, variant, onSelectPin]);

  const choose = (choice: PanelChoice) => update((current) => ({ ...current, choice }));
  function onRadioKey(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    // The arrows move between the two choices only: the Review tab around the panel moves between files
    // on ← / →, so the key must not reach it too.
    e.stopPropagation();
    const next = (i + (e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1) + 2) % 2;
    choose(next === 0 ? "approved" : "changes_requested");
    radios.current[next]?.focus();
  }

  async function submit() {
    if (problem || !draft.choice || talk.listening) return;
    const ok = await confirm(approverPanelConfirm(assets, draft));
    if (!ok) return;
    const choice = draft.choice;
    const note = approverPanelNote(assets, choice, draft.pins, draft.message);
    const pins = draftPinsToInput(draft.pins);
    run(
      async () => {
        const result = await submitApprovalReview(requestId, { decision: choice, note, pins });
        if (!result.error) {
          clear();
          onDone?.(choice);
        }
        return result;
      },
      () => onDecide?.(choice, note),
    );
  }

  async function reject() {
    if (talk.listening) return;
    const ok = await confirm({
      title: "Reject this round?",
      message: `It goes back to the assignee as rejected${draft.message.trim() ? ", with your message" : ""}.${
        draft.pins.length ? " Your pinned comments aren’t sent with a rejection." : ""
      }`,
      confirmLabel: "Reject",
      tone: "danger",
    });
    if (!ok) return;
    const note = draft.message.trim();
    run(
      async () => {
        const result = await submitApprovalReview(requestId, { decision: "rejected", note: note || null, pins: [] });
        if (!result.error) {
          clear();
          onDone?.("rejected");
        }
        return result;
      },
      () => onDecide?.("rejected", note),
    );
  }

  const surface = variant === "panel" ? "" : variant === "full" ? "rounded-[10px] border border-zinc-200 bg-white p-3.5 shadow-sm" : "";

  return (
    <div className={`flex flex-col gap-3 ${surface}`} data-approver-decision={variant}>
      <div className="flex items-center gap-2">
        <h3 className="text-xs font-semibold text-zinc-700">Your decision</h3>
        {hideTag ? null : <RoleTag role="team" suffix=" · You" />}
      </div>

      {canPin ? (
        <div data-approver-pins="">
          <p className="flex items-center gap-1.5 text-xs text-zinc-500">
            <MessageSquarePlus className="size-3.5 shrink-0" aria-hidden />
            {video ? "Use “Comment at …” under the video to pin a comment." : "Click the file to pin a comment on it."}
          </p>
          {filePins.length ? (
            <ol className="mt-2 space-y-1.5" aria-label="Your comments on this file">
              {filePins.map((p) => {
                const n = draftPinNumber(draft, p.key);
                const where = pinPlace(p);
                return (
                  <li
                    key={p.key}
                    className={`flex items-start gap-2 rounded-md border px-2 py-1.5 ${activePin === p.key ? "border-accent-300 bg-accent-50" : "border-zinc-200 bg-white"}`}
                    data-approver-pin={p.key}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectPin(activePin === p.key ? null : p.key)}
                      aria-pressed={activePin === p.key}
                      aria-label={`Show comment ${n} on the file`}
                      className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-dashed border-white bg-accent-500 text-[10px] font-semibold text-white ring-1 ring-accent-500"
                    >
                      {n}
                    </button>
                    <div className="min-w-0 flex-1">
                      <textarea
                        id={draftPinInputId(p.key)}
                        value={p.body}
                        rows={1}
                        maxLength={1000}
                        onChange={(e) => update((current) => editDraftPin(current, p.key, e.currentTarget.value))}
                        onFocus={() => onSelectPin(p.key)}
                        placeholder="What should change here?"
                        aria-label={`Comment ${n}`}
                        className="field-sizing-content max-h-32 min-h-6 w-full resize-none border-0 bg-transparent p-0 text-[13px] text-zinc-900 shadow-none outline-none placeholder:text-zinc-400 focus-visible:shadow-none"
                      />
                      {where ? <span className="text-2xs text-zinc-400">{where}</span> : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        update((current) => removeDraftPin(current, p.key));
                        if (activePin === p.key) onSelectPin(null);
                      }}
                      aria-label={`Remove comment ${n}`}
                      data-tooltip="Remove"
                      className="btn-icon size-6"
                    >
                      <Trash2 className="size-3.5" aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ol>
          ) : null}
          {nextPinnedFile ? (
            <button type="button" onClick={() => onShowFile(nextPinnedFile.id)} className="mt-1.5 text-xs font-medium text-accent-700 hover:underline" data-approver-other-pins="">
              {otherPins.length} {otherPins.length === 1 ? "comment" : "comments"} on other files
            </button>
          ) : null}
        </div>
      ) : draft.pins.length ? (
        <p className="text-xs text-zinc-600" data-approver-pins="">
          <MessageSquare className="mr-1 inline size-3.5" aria-hidden />
          {draft.pins.length} pinned {draft.pins.length === 1 ? "comment goes" : "comments go"} with your decision.
        </p>
      ) : onExpand ? (
        <p className="text-xs text-zinc-500" data-approver-pins="">
          <button type="button" onClick={onExpand} className="font-medium text-accent-700 hover:underline">
            Expand
          </button>{" "}
          to pin comments on the files.
        </p>
      ) : null}

      <div role="radiogroup" aria-label="Your decision" className="grid grid-cols-2 gap-2" data-approver-choice="">
        {(["approved", "changes_requested"] as const).map((choice, i) => {
          const on = draft.choice === choice;
          const approve = choice === "approved";
          return (
            <button
              key={choice}
              ref={(el) => {
                radios.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on || (!draft.choice && i === 0) ? 0 : -1}
              onClick={() => choose(choice)}
              onKeyDown={(e) => onRadioKey(e, i)}
              className={`flex h-10 items-center justify-center gap-1.5 rounded-lg border px-2 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-accent-400 ${
                on
                  ? approve
                    ? "border-green-600 bg-green-50 text-green-800 ring-1 ring-green-600"
                    : "border-amber-500 bg-amber-50 text-amber-900 ring-1 ring-amber-500"
                  : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400"
              }`}
              data-approver-choice-option={choice}
            >
              {approve ? <Check className="size-4" aria-hidden /> : <MessageSquare className="size-4" aria-hidden />}
              {approve ? "Approve" : "Request changes"}
            </button>
          );
        })}
      </div>

      <div>
        <label htmlFor={`${ids}-message`} className="text-xs font-medium text-zinc-700">
          {needsMessage ? "What needs to change?" : to}
          {needsMessage ? null : <span className="font-normal text-zinc-400"> (optional)</span>}
        </label>
        <div className="mt-1 flex items-start gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 focus-within:border-accent-500/60 focus-within:shadow-[0_0_0_3px_var(--focus-ring)]">
          <textarea
            ref={messageRef}
            id={`${ids}-message`}
            value={draft.message}
            rows={2}
            onChange={(e) => {
              if (talk.listening) talk.abandon();
              const value = e.currentTarget.value.slice(0, MAX_PANEL_MESSAGE);
              update((current) => ({ ...current, message: value }));
            }}
            aria-required={needsMessage || undefined}
            placeholder={needsMessage ? "Say what to change, or pin a comment on the file" : "Anything the assignee should know"}
            className="field-sizing-content max-h-48 min-h-10 flex-1 resize-none border-0 bg-transparent p-0 text-[13px] text-zinc-900 shadow-none outline-none placeholder:text-zinc-400 focus-visible:shadow-none"
            data-approver-message=""
          />
          <TalkButton dictation={talk} label={`Dictate a ${to.toLowerCase()}`} />
        </div>
        <DictationInterim dictation={talk} className="mt-1 px-3" />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto min-w-0 flex-1 basis-40 text-xs text-zinc-500" aria-live="polite" data-approver-review-problem="">
          {problem ?? (draft.choice === "approved" ? `Approves ${assets.length === 1 ? "the file" : `all ${assets.length} files`}.` : "It goes back to the assignee.")}
        </p>
        <button
          type="button"
          disabled={pending}
          onClick={() => void reject()}
          className="btn-ghost h-8 px-2.5 text-red-700 hover:bg-red-50"
          data-approver-reject=""
        >
          Reject…
        </button>
        <button
          type="button"
          disabled={pending || Boolean(problem) || talk.listening}
          onClick={() => void submit()}
          className={`btn-primary h-8 px-3 ${draft.choice === "approved" ? "bg-green-700 hover:bg-green-800" : ""}`}
          data-approver-submit=""
        >
          {pending ? "Sending…" : draft.choice === "changes_requested" ? "Request changes" : "Approve"}
        </button>
      </div>
    </div>
  );
}

// The full-screen review in the app (Expand from the task's Team approver block).
export function ApproverReviewDialog(props: Omit<Parameters<typeof ApproverReview>[0], "variant" | "onExpand"> & { onClose: () => void }) {
  const { onClose, ...rest } = props;
  return (
    <Dialog title="Review the files" description={`Round ${props.round.number}`} onClose={onClose} width="max-w-6xl">
      <ApproverReview
        {...rest}
        variant="full"
        onDone={(decision) => {
          rest.onDone?.(decision);
          onClose();
        }}
      />
    </Dialog>
  );
}

function FilePreview({ file, thumb = false }: { file: ReviewFile; thumb?: boolean }) {
  const kind = reviewMediaKind(file.name, file.contentType);
  const [broken, setBroken] = useState(false);
  const ext = file.name.match(/\.([A-Za-z0-9]{1,6})$/)?.[1]?.toUpperCase() ?? "FILE";
  const tile = (
    <span className="flex flex-col items-center gap-1 text-zinc-500">
      <FileText className={thumb ? "size-4" : "size-8"} aria-hidden />
      <span className="text-2xs font-semibold">{ext}</span>
    </span>
  );
  if (kind === "image" && !broken) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={`/attachments/${file.id}?preview=1`}
        alt={thumb ? "" : file.name}
        onError={() => setBroken(true)}
        className={thumb ? "size-full object-cover" : "max-h-full max-w-full object-contain"}
      />
    );
  }
  if (thumb) return tile;
  if (kind === "video") {
    return <video src={`/attachments/${file.id}?media=1`} controls className="max-h-full max-w-full" />;
  }
  return (
    <div className="flex flex-col items-center gap-2">
      {tile}
      <a
        href={kind === "pdf" ? `/attachments/${file.id}?preview=1` : `/attachments/${file.id}`}
        target="_blank"
        rel="noreferrer"
        className="btn-secondary h-7 px-2 text-xs"
      >
        {kind === "pdf" ? <ExternalLink className="size-3.5" aria-hidden /> : <Download className="size-3.5" aria-hidden />}
        {kind === "pdf" ? "Open PDF" : "Download"}
      </a>
    </div>
  );
}
