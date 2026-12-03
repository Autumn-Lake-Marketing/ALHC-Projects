"use client";

// The task card's Review tab. Nov 24 batch 45 built it (docs/design/task-card/png/06-review-tab.png); Nov 29
// batch 46 cleaned it up after Avi's notes (docs/design/review-tab/: the status said three times, the comment
// box in the middle of it, the reviewer's comments buried under the image). Top to bottom now:
//   1. One status line: what happens next, who acts (the blue Team approver / amber Outside reviewer tag),
//      the round, and the one main button for that step (reviewNextStep in @alhc/core/review-tab).
//   2. The feedback on the shown file first (the newest round's on top), next to a smaller preview with the
//      outside reviewer's pins. A pin and its comment light up together, whichever is clicked; Esc lets go.
//      A pending team approver's per-file review sits under the feedback; the comment box comes last, so
//      writing never hides what the reviewers said.
//   3. Collapsed history: the round's files with each reviewer's state, and every round, newest first —
//      since batch 47 (note 10) as a version timeline (version-timeline.tsx); a point shows that round here.
// Batch 47 (notes 6a, 9): a file chip elsewhere (a comment, a task's name, the pane's history) opens this tab
// on its file, round, and comment or pin (`focus`, from review-focus.ts); an older round says so, with a way
// back to the latest.
// Two columns when the pane is wide, stacked (feedback first) in the side pane and on phones. ← / → move
// between files. Nothing here decides anything: the approval logic is the database's and the step track's.

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, CircleDot, Clock, FileText, Lock, MessageSquare, Send, Upload } from "lucide-react";
import { approvalTrack, type ApprovalTrack, type TrackStep } from "@alhc/core/approval-track";
import { approverReviewFiles, sentByViewer, viewerOpenRequest } from "@alhc/core/approver-review";
import type { TeamPin } from "@alhc/core/api/approvals/model";
import { reviewSendGate } from "@alhc/core/external-review";
import type { Profile } from "@alhc/core/api/people/model";
import type { ApprovalRound, TaskDetail } from "@alhc/core/api/task-pane/model";
import { displayName } from "@alhc/core/people";
import { taskPermissions } from "@alhc/core/permissions";
import { reviewMediaKind, type TaskReviewRound } from "@alhc/core/review-checks";
import {
  feedbackFirst,
  fileCommentBody,
  fileComments,
  latestRoundKey,
  outsideFileChip,
  outsidePinKey,
  pinnedCommentKeys,
  teamPinKey,
  toggleHighlight,
  reviewFileLabel,
  resolveHighlightKey,
  reviewNextStep,
  reviewTabShown,
  stepFile,
  teamFileChip,
  type FileChip,
  type FileComment,
  type NextStep,
  type ReviewHighlight,
  type ReviewTabFile,
} from "@alhc/core/review-tab";
import { ReviewViewer, type ViewerPin } from "@/components/review/review-viewer";
import { isTypingTarget } from "@/components/shortcuts/keyboard";
import { openPopoverCount } from "@/components/overlay-registry";
import { TalkButton, DictationInterim } from "@/components/dictation-button";
import { textareaTarget, useDictation } from "@/lib/dictation";
import { useServerAction } from "@/components/toast";
import { addComment } from "@/lib/actions/comments";
import { loadApprovalPins } from "@/lib/actions/approvals";
import { formatDueDate } from "@/lib/dates";
import { addPendingComment, dropPendingComment, settlePendingComment } from "./pending-comments-store";
import { ApproverReview, draftViewerPins, useApproverDraft } from "./approver-review";
import { RoleTag } from "./approval-track";
import { requestApprovalAction } from "./approval-action";
import { FeedbackSubtaskButton } from "./feedback-subtask";
import type { ReviewFocus } from "./review-focus";
import { useReviewEvents } from "./review-events";
import { canAddSubtask } from "./task-subtasks";
import { useOutsideRounds } from "./use-outside-rounds";
import { VersionTimeline } from "./version-timeline";
import { versionTimeline } from "@alhc/core/version-timeline";
import { SendReviewDialog } from "./send-review-dialog";
import { canActOnApproval } from "./task-approval-banner";

const noop = () => () => {};

// "Dec 9" in the viewer's zone (drawn only in the browser, so the server render never disagrees).
function LocalDay({ iso }: { iso: string }) {
  const ready = useSyncExternalStore(noop, () => true, () => false);
  if (!ready) return <time dateTime={iso} />;
  return <time dateTime={iso}>{new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</time>;
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

// Smooth scrolling unless the viewer asked for less motion.
function scrollIntoViewGently(el: Element | null) {
  if (!el) return;
  const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reduce ? "auto" : "smooth" });
}

// The id of a comment's row (a pin scrolls it into view).
export function reviewCommentDomId(taskId: string, key: string): string {
  return `review-comment-${taskId}-${key.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

export function TaskReviewTab({
  task,
  profiles,
  memberId,
  onGoToStep,
  initialOutsideRounds,
  focus = null,
}: {
  task: TaskDetail;
  profiles: Profile[];
  memberId: string;
  // Opens the Task tab at the Team approver / Outside reviewer block (the card's step-track jump).
  onGoToStep?: (role: "team" | "outside") => void;
  // The outside reviewer's rounds when the caller already has them (the tests); else they load here.
  initialOutsideRounds?: TaskReviewRound[];
  // Batch 47: a file chip's request (a new `seq` each time): the file, its round, and what to light up.
  focus?: (ReviewFocus & { seq: number }) | null;
}) {
  const profilesById = new Map(profiles.map((p) => [p.id, p]));
  const nameOf = (id: string) => {
    const p = profilesById.get(id);
    return p ? displayName(p) : "Someone";
  };
  const track = approvalTrack(task, { nameOf });
  const teamStep = track?.steps.find((s) => s.role === "team") ?? null;
  const outsideStep = track?.steps.find((s) => s.role === "outside") ?? null;
  const teamRounds = task.approval?.rounds ?? [];
  const latest = teamRounds[0] ?? null;
  const hasOutside = Boolean(outsideStep || task.externalReview?.latest);

  // The outside reviewer's rounds (files, pins), as the Reviews tab reads them; reloaded after a review is
  // sent, sent again, or withdrawn in this browser (review-events.ts), and when the task changes.
  const rounds = useOutsideRounds(task, hasOutside, initialOutsideRounds);
  const outsideRounds = useMemo(() => rounds ?? [], [rounds]);
  const loadingOutside = hasOutside && rounds === undefined;

  // Dec 3 batch 47: the team approvers' pins (saved with each decision), reloaded when a request is decided.
  const [teamPins, setTeamPins] = useState<TeamPin[]>([]);
  const { version } = useReviewEvents(task.id);
  const decidedKey = teamRounds.map((r) => `${r.id}:${r.requests.map((q) => q.status).join(",")}`).join("|");
  useEffect(() => {
    if (!teamRounds.length) return;
    let live = true;
    loadApprovalPins(task.id)
      .then((result) => {
        // A failed reload keeps what's on screen.
        if (live && result.data) setTeamPins(result.data);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when a round or a decision changes
  }, [task.id, decidedKey, version]);


  // Batch 47: the round on screen (null = the latest); a history point or a file chip picks another.
  const [roundKey, setRoundKey] = useState<string | null>(focus?.roundKey ?? null);
  const latestKey = latestRoundKey(teamRounds, outsideRounds, task.attachments);
  // A round without files to show (sent with final text only) shows the latest round's files, as the latest.
  const shown = reviewTabShown(roundKey, teamRounds, outsideRounds, task.attachments);
  const files = shown.files;
  const viewingKey = shown.key;
  const olderRound = Boolean(roundKey && viewingKey && viewingKey !== latestKey);
  const labels = files.map((f, i) => reviewFileLabel(f.name, i, f.contentType));
  const [selectedId, setSelectedId] = useState<string | null>(focus?.attachmentId ?? null);
  const [highlight, setHighlight] = useState<ReviewHighlight>(focus?.highlightKey ? { key: focus.highlightKey, from: "link" } : null);
  const [sendingOutside, setSendingOutside] = useState(false);
  const index = Math.max(0, files.findIndex((f) => f.attachmentId === selectedId));
  const selected = files[index] ?? null;
  const selectedLabel = selected ? labels[index] : null;
  const select = (attachmentId: string) => {
    setSelectedId(attachmentId);
    setHighlight(null);
  };

  // A file chip's request: its round, its file, and the comment or pin it's about (the tab mounts with it
  // when it was just opened, else takes it here). An outside pin lights up once the outside rounds are here:
  // the highlight is kept and counts only while its comment is on the shown file (`active` below).
  const lastFocus = useRef<number | null>(focus?.seq ?? null);
  useEffect(() => {
    if (!focus || lastFocus.current === focus.seq) return;
    lastFocus.current = focus.seq;
    setRoundKey(focus.roundKey ?? null);
    setSelectedId(focus.attachmentId);
    setHighlight(focus.highlightKey ? { key: focus.highlightKey, from: "link" } : null);
  }, [focus]);

  const previewRef = useRef<HTMLDivElement>(null);
  const decisionId = `review-my-decision-${task.id}`;


  const roundFileNames = (round: Pick<ApprovalRound, "attachmentIds">) =>
    round.attachmentIds.flatMap((id) => task.attachments.filter((a) => a.id === id).map((a) => a.fileName));

  // The viewer's open decision on a round with files: decided here in one panel (Dec 3 batch 47). Whoever sent
  // the round never decides on it (note 6b); they comment like everyone else. The panel shows only while the
  // latest round is on screen (a history point can show an older one).
  const perms = taskPermissions(task);
  const myDecision = perms.canComment ? viewerOpenRequest(latest, memberId) : null;
  const sentByMe = sentByViewer(latest, memberId);
  const myFiles = myDecision && latest ? approverReviewFiles(latest, task.attachments) : [];
  const approverDraft = useApproverDraft(myDecision?.id ?? "none", myFiles);
  const [draftActive, setDraftActive] = useState<string | null>(null);
  const myRequest = olderRound ? null : myDecision;

  const teamName = teamStep
    ? teamStep.personIds.length === 0
      ? "Team"
      : teamStep.personIds.length <= 2
        ? teamStep.personIds.map((id) => firstName(nameOf(id))).join(" + ")
        : "Team"
    : "";
  const outsideName = outsideStep?.outside
    ? firstName(outsideStep.outside.name ?? outsideStep.outside.email.split("@")[0])
    : task.externalReview?.latest
      ? firstName(task.externalReview.latest.recipientName ?? task.externalReview.latest.recipientEmail.split("@")[0])
      : "";

  const outsideRoundForFile = selected?.outsideRoundId ? outsideRounds.find((r) => r.id === selected.outsideRoundId) : undefined;
  const outsidePins: ViewerPin[] =
    selected && outsideRoundForFile
      ? outsideRoundForFile.pins
          .filter((p) => p.assetId === selected.outsideAssetId)
          .map((p) => ({
            key: outsidePinKey(outsideRoundForFile.id, p.number),
            number: p.number,
            page: p.page,
            x: p.x,
            y: p.y,
            time: p.time,
            body: p.body,
            tone: "outside" as const,
          }))
      : [];
  // The team approvers' saved pins on the shown file (blue), from rounds this tab shows.
  const savedTeamPins: ViewerPin[] = selected
    ? teamPins
        .filter((p) => p.attachmentId === selected.attachmentId && teamRounds.some((r) => r.id === p.roundId))
        .map((p) => ({ key: teamPinKey(p.id), number: p.number, page: p.page, x: p.x, y: p.y, time: p.time, body: p.body, tone: "team" as const }))
    : [];
  const pins: ViewerPin[] = [...outsidePins, ...savedTeamPins];
  // The pending approver's own pins on the shown file (dashed blue, not sent yet): click the file to add one.
  const myFileShown = Boolean(myRequest && selected && myFiles.some((f) => f.id === selected.attachmentId));
  const draftPins = myFileShown && selected ? draftViewerPins(approverDraft.draft, selected.attachmentId) : [];
  const comments = selected
    ? feedbackFirst(fileComments(selected, teamRounds, outsideRounds, { nameOf, roundFileNames, comments: task.comments, teamPins }))
    : [];
  const pinnedKeys = pinnedCommentKeys(comments, pins.map((p) => p.key));
  // A highlight whose pin isn't on the shown file any more (a newer round loaded) lets go. One that came
  // from a file chip may be a comment without a pin (batch 47).
  // A feedback pill's "team:<request id>" lights up that approver's first row on the file (a pin, the note,
  // or the round message: resolveHighlightKey).
  const linkKey = highlight?.from === "link" ? resolveHighlightKey(highlight.key, comments) : null;
  const active: ReviewHighlight = !highlight
    ? null
    : highlight.from === "link"
      ? linkKey
        ? { key: linkKey, from: "link" }
        : null
      : pinnedKeys.has(highlight.key)
        ? highlight
        : null;

  // The first Esc lets go of a highlighted pin (wherever the focus is), the next one is the pane's: this
  // listener on the document runs before the pane's on the window, which skips a handled Escape.
  // A pin picked on the file brings its comment into view; a comment picked brings its pin into view.
  useEffect(() => {
    if (!highlight || highlight.from === "link") return;
    if (highlight.from === "pin") scrollIntoViewGently(document.getElementById(reviewCommentDomId(task.id, highlight.key)));
    else scrollIntoViewGently(previewRef.current?.querySelector(`[data-pin-key="${CSS.escape(highlight.key)}"]`) ?? null);
  }, [highlight, task.id]);
  // From a file chip (batch 47): the comment into view in the pane, and its pin (if any) within the preview
  // only — once the comment is on screen (an outside pin's comment arrives with the outside rounds).
  const activeLink = active?.from === "link" ? active.key : null;
  useEffect(() => {
    if (!activeLink) return;
    scrollIntoViewGently(document.getElementById(reviewCommentDomId(task.id, activeLink)));
    const box = previewRef.current;
    const pin = box?.querySelector<HTMLElement>(`[data-pin-key="${CSS.escape(activeLink)}"]`);
    if (box && pin) {
      const top = pin.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
      box.scrollTop = Math.max(0, top - box.clientHeight / 2);
    }
  }, [activeLink, task.id]);

  const hasHighlight = active !== null || draftActive !== null;
  useEffect(() => {
    if (!hasHighlight) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isTypingTarget(e.target)) return;
      // A dialog over the card (not the full-screen pane itself) handles its own Escape.
      if (document.querySelector('[role="dialog"]:not([data-task-pane]), [role="alertdialog"]')) return;
      // An open menu closes first (its own Escape listener doesn't look at defaultPrevented).
      if (openPopoverCount() > 0) return;
      e.preventDefault();
      setHighlight(null);
      setDraftActive(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [hasHighlight]);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || isTypingTarget(e.target)) return;
    // A radio group (the decision's Approve / Request changes) uses the arrows itself.
    if (e.target instanceof Element && e.target.closest('[role="radiogroup"]')) return;
    if (e.target instanceof HTMLVideoElement || files.length < 2) return;
    e.preventDefault();
    const next = stepFile(index, files.length, e.key === "ArrowRight" ? 1 : -1);
    select(files[next].attachmentId);
  }

  if (!track && files.length === 0 && !loadingOutside) {
    return (
      <div data-review-tab="empty" className="rounded-lg border border-dashed border-zinc-200 px-4 py-8 text-center text-sm text-zinc-500">
        No review yet. When this task goes to the team for approval or to an outside reviewer, its files, comments,
        and rounds show here.
      </div>
    );
  }

  const points = versionTimeline(teamRounds, outsideRounds, task.attachments, nameOf);
  const viewingPoint = olderRound ? (points.find((p) => p.key === viewingKey) ?? null) : null;
  const canSubtask = canAddSubtask(task);
  const outsideAnswered = outsideStep?.state === "done" || outsideStep?.state === "changes" || outsideRounds.some((r) => r.decidedAt);

  // The one status line.
  const assigneeName = task.assigneeId ? firstName(nameOf(task.assigneeId)) : null;
  const teamDeciders = (latest?.requests ?? [])
    .filter((r) => r.status === "changes_requested" || r.status === "rejected")
    .map((r) => firstName(nameOf(r.approverId)));
  const next: NextStep | null = track
    ? reviewNextStep(track, {
        myDecision: Boolean(myDecision),
        canSendOutside: reviewSendGate(task, memberId).allowed,
        canActOnApproval: canActOnApproval(task, memberId),
        canChangeApprovers: perms.canEdit && !task.completedAt,
        teamDeciders,
        assigneeName,
        fileCount: myFiles.length,
        sentByMe,
      })
    : null;

  function runAction(step: NextStep) {
    const action = step.action;
    if (!action) return;
    if (action.kind === "review") {
      // Back on the latest round first (an older one may be on screen), then to the viewer's review.
      setRoundKey(null);
      requestAnimationFrame(() => {
        const el = document.getElementById(decisionId);
        scrollIntoViewGently(el);
        el?.focus({ preventScroll: true });
      });
    } else if (action.kind === "send_outside") {
      setSendingOutside(true);
    } else if (action.kind === "team_send" || action.kind === "team_setup") {
      // The Team approver block (Task tab) takes the request when it mounts: Ready for approval or the setup.
      onGoToStep?.("team");
      requestApprovalAction(task.id, action.kind === "team_send" ? "send" : "setup");
    } else {
      onGoToStep?.(action.role);
    }
  }

  // The round the shown file was sent in ("Round 2 version"): the round on screen when an older one is.
  const fileRound = viewingPoint
    ? viewingPoint.round
    : selected
      ? (teamRounds.find((r) => r.attachmentIds.includes(selected.attachmentId))?.number ?? outsideRoundForFile?.round ?? null)
      : null;

  const selectComment = (key: string) => setHighlight((current) => toggleHighlight(current, key, "comment"));

  return (
    <>
    <div className="@container/review" onKeyDown={onKeyDown} data-review-tab="">
      {next ? (
        <StatusLine
          step={next}
          track={track}
          teamStep={teamStep}
          outsideStep={outsideStep}
          teamName={teamName}
          outsideName={outsideName}
          nameOf={nameOf}
          onAction={() => runAction(next)}
          // The viewer's own decision panel is open below: it carries the Team approver tag and is where they
          // review, so the line above doesn't repeat the tag or offer "Review the files".
          deciding={Boolean(myRequest && next.action?.kind === "review")}
        />
      ) : null}

      {viewingPoint ? (
        <div
          className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-[13px] text-zinc-700"
          role="status"
          data-review-older-round={viewingPoint.key}
        >
          <span className="min-w-0 flex-1">
            Viewing <b className="font-semibold text-zinc-900">Round {viewingPoint.round} · v{viewingPoint.version}</b>, an older version.
          </span>
          <button type="button" onClick={() => setRoundKey(null)} className="btn-secondary h-7 px-2.5 text-xs" data-review-back-latest="">
            Back to the latest
          </button>
        </div>
      ) : null}

      <div className="mt-3.5 grid gap-[18px] @min-[44rem]/review:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]" data-review-main="">
        {/* The feedback on the shown file: first in reading order (and on narrow screens on top). */}
        <section className="min-w-0" aria-labelledby={`review-feedback-${task.id}`} data-review-feedback="">
          <div className="mb-2 flex min-w-0 items-center gap-2">
            <h3 id={`review-feedback-${task.id}`} className="min-w-0 truncate text-[13px] font-semibold text-zinc-900">
              Feedback{selectedLabel ? <span className="font-normal text-zinc-500"> on {selectedLabel.label}</span> : null}
            </h3>
            {files.length > 1 ? (
              <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 text-xs text-zinc-500" data-review-file-switch="">
                <button
                  type="button"
                  onClick={() => select(files[stepFile(index, files.length, -1)].attachmentId)}
                  aria-label="Previous file"
                  data-tooltip="Previous file (←)"
                  className="btn-icon size-6"
                >
                  <ChevronLeft className="size-3.5" aria-hidden />
                </button>
                <span aria-live="polite">
                  File {index + 1} of {files.length}
                </span>
                <button
                  type="button"
                  onClick={() => select(files[stepFile(index, files.length, 1)].attachmentId)}
                  aria-label="Next file"
                  data-tooltip="Next file (→)"
                  className="btn-icon size-6"
                >
                  <ChevronRight className="size-3.5" aria-hidden />
                </button>
              </span>
            ) : null}
          </div>

          {comments.length ? (
            <ol className="space-y-1" data-review-comments="">
              {comments.map((c) => (
                <CommentRow
                  key={c.key}
                  comment={c}
                  domId={reviewCommentDomId(task.id, c.key)}
                  pinned={pinnedKeys.has(c.key)}
                  active={active?.key === c.key}
                  onSelect={() => selectComment(c.key)}
                  subtask={
                    // Batch 47: feedback on any round becomes a subtask here (the pane's history no longer quotes it).
                    canSubtask && selected && c.role !== "comment" ? (
                      <FeedbackSubtaskButton
                        task={task}
                        feedback={c.text}
                        from={c.authorName}
                        file={{ id: selected.attachmentId, name: selected.name }}
                        roundKey={roundKeyOfComment(c, teamRounds)}
                        className="-ml-1.5"
                      />
                    ) : null
                  }
                />
              ))}
            </ol>
          ) : loadingOutside ? null : (
            <p className="rounded-lg bg-zinc-50 px-3 py-2.5 text-[12.5px] text-zinc-500" data-review-no-feedback="">
              {!selected
                ? "No files yet."
                : hasOutside && !outsideAnswered && outsideName
                  ? `No feedback yet. ${outsideName}’s pinned comments show here in yellow after the review.`
                  : "No feedback on this file yet."}
            </p>
          )}
          {/* The team's notes show at once; the outside reviewer's pins once their rounds load. */}
          {loadingOutside ? (
            <div className="mt-2 space-y-2" aria-hidden data-review-comments-loading="">
              <span className="skeleton block h-4 w-3/4 rounded" />
              <span className="skeleton block h-4 w-1/2 rounded" />
            </div>
          ) : null}

          {/* The viewer's own decision (a pending team approver): one panel for the whole round. */}
          {myRequest && latest ? (
            <section
              id={decisionId}
              tabIndex={-1}
              aria-label="Your decision"
              className="mt-3 scroll-mt-4 rounded-[10px] border border-[#c0d1f1] bg-[#f6f8fd] px-3.5 py-3 outline-none focus-visible:ring-2 focus-visible:ring-accent-400"
              data-review-my-decision=""
            >
              <RoleTag role="team" suffix=" · You" />
              {myFiles.length && selected && myFileShown ? (
                <div className="mt-2">
                  <ApproverReview
                    variant="panel"
                    hideTag
                    taskId={task.id}
                    requestId={myRequest.id}
                    round={latest}
                    attachments={task.attachments}
                    fileId={selected.attachmentId}
                    onSelectFile={select}
                    assigneeName={assigneeName}
                    activePin={draftActive}
                    onSelectPin={setDraftActive}
                  />
                </div>
              ) : (
                <p className="mt-2 text-[13px] text-zinc-600">
                  This round has no files to review one by one.{" "}
                  {onGoToStep ? (
                    <button type="button" onClick={() => onGoToStep("team")} className="font-medium text-accent-700 hover:underline">
                      Decide in the Team approver block
                    </button>
                  ) : (
                    "Decide in the Team approver block on the Task tab."
                  )}
                </p>
              )}
            </section>
          ) : null}

          {/* Teammates' comments on the file. The pending approver uses pins and their message instead; whoever
              sent the round adds notes as a normal comment (they never give approver feedback on their own work). */}
          {selected && perms.canComment && !myRequest && !sentByMe ? (
            <FileCommentBox key={selected.attachmentId} task={task} memberId={memberId} file={selected} label={selectedLabel?.label ?? selected.name} />
          ) : null}
          {sentByMe ? (
            <p className="mt-3 text-[12.5px] text-zinc-500" data-review-sent-by-me="">
              You sent this round, so you don’t decide on it. Add notes as a normal comment below.
            </p>
          ) : null}
        </section>

        {/* A smaller preview of the shown file, with the outside reviewer's pins (amber). */}
        <div className="min-w-0" data-review-preview-column="">
          <div
            ref={previewRef}
            tabIndex={files.length ? 0 : -1}
            aria-label={selectedLabel ? `${selectedLabel.label}. Use the left and right arrow keys for the other files.` : "No files yet"}
            className="relative flex min-h-[10rem] justify-center overflow-auto rounded-[10px] border border-zinc-200 bg-zinc-100 p-3 outline-none focus-visible:ring-2 focus-visible:ring-accent-400 @min-[44rem]/review:min-h-[14rem] @min-[44rem]/review:max-h-[24rem] [&_[data-pin-key][data-active]]:scale-125 [&_[data-pin-key]]:transition-transform [&_img]:max-h-[14rem] @min-[44rem]/review:[&_img]:max-h-[20rem]"
            data-review-preview=""
          >
            {selected ? (
              <div className="my-auto w-full">
                <ReviewViewer
                  key={selected.attachmentId}
                  file={{
                    id: selected.outsideAssetId ?? selected.attachmentId,
                    name: selected.name,
                    label: selectedLabel?.label,
                    contentType: selected.contentType,
                    src: `/attachments/${selected.attachmentId}?media=1`,
                    downloadHref: `/attachments/${selected.attachmentId}?download`,
                  }}
                  pins={[...pins, ...draftPins]}
                  activePin={active?.key ?? draftActive}
                  onPick={
                    myFileShown && selected
                      ? (place) => {
                          setHighlight(null);
                          setDraftActive(approverDraft.addPin(selected.attachmentId, place));
                        }
                      : undefined
                  }
                  onSelectPin={(key) => {
                    if (draftPins.some((p) => p.key === key)) {
                      setHighlight(null);
                      setDraftActive((current) => (current === key ? null : key));
                    } else {
                      setDraftActive(null);
                      setHighlight((current) => toggleHighlight(current, key, "pin"));
                    }
                  }}
                />
              </div>
            ) : loadingOutside ? (
              <span className="skeleton my-auto h-32 w-28 rounded" aria-hidden />
            ) : (
              <p className="my-auto max-w-xs text-center text-sm text-zinc-500">
                The files show here once the task is sent{teamStep ? " for approval" : " for review"}.
              </p>
            )}
          </div>
          {selected && selectedLabel ? (
            <p className="mt-1.5 flex min-w-0 items-center gap-1.5 text-xs text-zinc-500" data-review-preview-caption="">
              <span className="min-w-0 truncate font-medium text-zinc-700" title={selectedLabel.stored ?? selectedLabel.label} data-review-file-name="">
                {selectedLabel.label}
              </span>
              {fileRound ? <span className="shrink-0">· Round {fileRound} version</span> : null}
              {pins.length ? (
                <span className="shrink-0">
                  · {pins.length} {pins.length === 1 ? "pin" : "pins"}
                </span>
              ) : null}
            </p>
          ) : null}
        </div>
      </div>

      {/* History: the round's files with each reviewer's state, then every round. Closed by default. */}
      <div className="mt-5 space-y-2">
        {files.length > 1 ? (
          <Disclosure label="Files" count={files.length} dataKey="files">
            <ul className="flex gap-2.5 overflow-x-auto pb-1" aria-label="Files and each reviewer’s state" data-review-strip="">
              {files.map((f, i) => (
                <li key={f.attachmentId}>
                  <StripFile
                    file={f}
                    label={labels[i]}
                    selected={f.attachmentId === selected?.attachmentId}
                    onSelect={() => select(f.attachmentId)}
                    team={teamStep ? { name: teamName, chip: teamFileChip(teamRounds, f, roundFileNames) } : null}
                    outside={
                      outsideStep || task.externalReview?.latest
                        ? { name: outsideName, chip: loadingOutside ? null : outsideFileChip(outsideRounds, f, outsideStep?.state ?? "current") }
                        : null
                    }
                  />
                </li>
              ))}
            </ul>
          </Disclosure>
        ) : null}
        {points.length || loadingOutside ? (
          <Disclosure label="History" count={points.length ? points.length : null} countWord={points.length === 1 ? "round" : "rounds"} dataKey="history">
            <VersionTimeline
              points={points}
              viewingKey={viewingKey}
              nameOf={(id) => (id ? nameOf(id) : "Someone")}
              memberId={memberId}
              loading={loadingOutside}
              onOpen={(p) => {
                // The newest point is "the latest" even when it was sent without files (text only).
                setRoundKey(p.key === latestKey || p.current ? null : p.key);
                setSelectedId(p.files.find((f) => !f.removed)?.id ?? null);
                setHighlight(null);
                scrollIntoViewGently(document.getElementById(`review-feedback-${task.id}`));
              }}
            />
          </Disclosure>
        ) : null}
        {rounds === null ? (
          <p className="text-xs text-zinc-500" role="alert">
            Couldn’t load the outside reviewer’s rounds.
          </p>
        ) : null}
      </div>

    </div>
    {sendingOutside ? <SendReviewDialog task={task} onClose={() => setSendingOutside(false)} /> : null}
    </>
  );
}

const TONE_EDGE: Record<NextStep["tone"], string> = {
  blue: "border-l-accent-500",
  amber: "border-l-amber-500",
  green: "border-l-green-500",
  red: "border-l-red-500",
  grey: "border-l-zinc-300",
};

function StatusLine({
  step,
  track,
  teamStep,
  outsideStep,
  teamName,
  outsideName,
  nameOf,
  onAction,
  deciding = false,
}: {
  step: NextStep;
  track: ApprovalTrack | null;
  teamStep: TrackStep | null;
  outsideStep: TrackStep | null;
  teamName: string;
  outsideName: string;
  nameOf: (id: string) => string;
  onAction: () => void;
  deciding?: boolean;
}) {
  // The step the line is about, for "sent … by …" and "due …".
  const about = step.role === "outside" ? outsideStep : step.role === "team" ? teamStep : (teamStep ?? outsideStep);
  const tagRole: "team" | "outside" | null = deciding ? null : step.role === "outside" ? "outside" : step.role === "team" ? "team" : null;
  const action = deciding ? null : step.action;
  const tagName = tagRole === "outside" ? outsideName : tagRole === "team" ? teamName : "";
  // "Sent …" only for a step that went out this round (not under "the email didn't go out").
  const sent =
    about?.sentAt && about.status !== "The email didn’t go out" && (about.state === "current" || about.state === "changes" || about.state === "rejected") ? about.sentAt : null;
  const due = about?.dueOn && (about.state === "current" || about.state === "locked") ? about.dueOn : null;
  const ActionIcon = action?.kind === "review" || action?.label === "Decide" ? Check : action?.label.startsWith("Upload") ? Upload : Send;
  const amber = step.role === "outside";
  return (
    <section
      aria-label="What happens next"
      className={`rounded-[10px] border border-l-4 border-zinc-200 bg-white px-3.5 py-3 ${TONE_EDGE[step.tone]}`}
      data-review-status={step.role}
      data-review-status-tone={step.tone}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <div className="flex flex-wrap items-center gap-1.5">
            {tagRole ? <RoleTag role={tagRole} small suffix={tagName && tagName !== "Team" ? ` · ${tagName}` : undefined} /> : null}
            {track?.round ? (
              <span className="rounded bg-zinc-100 px-1.5 text-[10px] leading-4 font-semibold tracking-[0.04em] text-zinc-600 uppercase" data-review-round-chip="">
                Round {track.round}
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-sm leading-5 font-medium text-zinc-900" data-review-next="">
            {step.text}
          </p>
          {about && (sent || due) && step.role !== "done" ? (
            <p className="mt-0.5 text-xs text-zinc-500" data-review-status-detail="">
              {sent ? (
                <>
                  Sent <LocalDay iso={sent} />
                  {about.sentBy ? ` by ${nameOf(about.sentBy)}` : ""}
                </>
              ) : null}
              {sent && due ? " · " : null}
              {due ? `due ${formatDueDate(due)}` : null}
            </p>
          ) : null}
        </div>
        {action ? (
          <button
            type="button"
            onClick={onAction}
            className={`btn-primary h-8 shrink-0 px-3 text-xs ${amber ? "bg-amber-600 hover:bg-amber-700" : ""}`}
            data-review-action={action.kind}
          >
            <ActionIcon className="size-3.5" aria-hidden />
            {action.label}
          </button>
        ) : null}
      </div>
    </section>
  );
}

function CommentRow({
  comment: c,
  domId,
  pinned,
  active,
  onSelect,
  subtask = null,
}: {
  comment: FileComment;
  domId: string;
  pinned: boolean;
  active: boolean;
  onSelect: () => void;
  subtask?: ReactNode;
}) {
  const badge = (
    <span
      aria-hidden
      className={`inline-flex size-[22px] shrink-0 items-center justify-center rounded-[99px_99px_99px_2px] border-2 border-white text-[11px] font-bold text-white shadow-sm transition-transform ${
        c.role === "team" ? "bg-accent-500" : c.role === "comment" ? "bg-zinc-500" : active ? "bg-amber-700" : "bg-amber-500"
      } ${active ? "scale-110" : ""}`}
    >
      {c.number}
    </span>
  );
  const body = (
    <span className="min-w-0">
      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-zinc-500">
        <b className="font-semibold text-zinc-900">{c.authorName}</b>
        {c.role === "comment" ? (
          <span>· Comment</span>
        ) : (
          <RoleTag role={c.role} small />
        )}
        {c.round !== null ? <span>· round {c.round}</span> : null}
      </span>
      <span className="mt-0.5 block whitespace-pre-line text-zinc-800">{c.text}</span>
    </span>
  );
  const row = `flex w-full gap-2.5 rounded-lg px-2 py-1.5 text-left text-[12.5px] leading-[18px] transition-colors`;
  return (
    <li id={domId} data-review-comment={c.role} data-active={active ? "" : undefined} className="scroll-mt-4">
      {pinned ? (
        <button
          type="button"
          onClick={onSelect}
          aria-pressed={active}
          aria-label={`Comment ${c.number} by ${c.authorName}: ${c.text}. ${active ? "Shown on the file." : "Show it on the file."}`}
          className={`${row} ${active ? "bg-amber-50 ring-1 ring-amber-300" : "hover:bg-zinc-50"} focus-visible:outline-2 focus-visible:outline-accent-500`}
        >
          {badge}
          {body}
        </button>
      ) : (
        // Lit up when a file chip elsewhere pointed here (batch 47).
        <div className={`${row} ${active ? (c.role === "outside" ? "bg-amber-50 ring-1 ring-amber-300" : "bg-accent-50 ring-1 ring-accent-200") : ""}`}>
          {badge}
          {body}
        </div>
      )}
      {subtask ? <div className="pl-[38px]">{subtask}</div> : null}
    </li>
  );
}

function Disclosure({
  label,
  count,
  countWord,
  dataKey,
  children,
}: {
  label: string;
  // null = not known yet (loading): no count.
  count: number | null;
  countWord?: string;
  dataKey: string;
  children: ReactNode;
}) {
  return (
    <details className="group rounded-[10px] border border-zinc-200" data-review-disclosure={dataKey}>
      <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-[10px] px-3 py-2 text-[13px] font-medium text-zinc-700 select-none hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-accent-500 [&::-webkit-details-marker]:hidden">
        <ChevronDown className="size-3.5 -rotate-90 text-zinc-400 transition-transform group-open:rotate-0" aria-hidden />
        {label}
        {count !== null ? (
          <span className="font-normal text-zinc-500">
            · {count}
            {countWord ? ` ${countWord}` : ""}
          </span>
        ) : null}
      </summary>
      <div className="px-3 pt-1 pb-3">{children}</div>
    </details>
  );
}

const CHIP_ICON: Record<FileChip, typeof Check> = {
  approved: Check,
  feedback: MessageSquare,
  pending: Clock,
  locked: Lock,
  waiting: CircleDot,
  answered: CircleDot,
};

const CHIP_WORD: Record<FileChip, string> = {
  approved: "approved",
  feedback: "has feedback",
  pending: "reviewing",
  locked: "after the team",
  waiting: "not sent yet",
  answered: "answered, nothing pinned",
};

function MiniChip({ role, name, chip }: { role: "team" | "outside"; name: string; chip: FileChip }) {
  const Icon = CHIP_ICON[chip];
  return (
    <span
      data-file-chip={`${role}:${chip}`}
      aria-label={`${role === "team" ? "Team approver" : "Outside reviewer"} ${name}: ${CHIP_WORD[chip]}`}
      className={`inline-flex items-center gap-[3px] rounded px-[5px] text-[10.5px] leading-4 font-semibold ${
        role === "team" ? "bg-[#dfe8f8] text-[#2a457f]" : "bg-amber-100 text-amber-800"
      } ${chip === "waiting" ? "opacity-60" : ""}`}
    >
      <Icon className={`size-2.5 ${chip === "approved" ? "text-green-700" : ""}`} strokeWidth={2.5} aria-hidden />
      {name}
    </span>
  );
}

function StripFile({
  file,
  label,
  selected,
  onSelect,
  team,
  outside,
}: {
  file: ReviewTabFile;
  label: { label: string; stored: string | null };
  selected: boolean;
  onSelect: () => void;
  team: { name: string; chip: FileChip } | null;
  outside: { name: string; chip: FileChip | null } | null;
}) {
  const kind = reviewMediaKind(file.name, file.contentType);
  const [broken, setBroken] = useState(false);
  const ext = file.name.match(/\.([A-Za-z0-9]{1,6})$/)?.[1]?.toUpperCase() ?? "FILE";
  return (
    <div className={`w-[150px] rounded-[9px] border-2 p-[3px] ${selected ? "border-accent-500" : "border-transparent"}`}>
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        aria-label={`${label.label}${selected ? " (shown)" : ""}`}
        className="block w-full overflow-hidden rounded-md border border-zinc-200 bg-white text-left hover:border-zinc-300"
      >
        <span className="flex h-[62px] items-center justify-center bg-zinc-50 text-zinc-400">
          {kind === "image" && !broken ? (
            // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link to the private bucket
            <img src={`/attachments/${file.attachmentId}?preview=1`} alt="" onError={() => setBroken(true)} className="size-full object-cover" />
          ) : (
            <span className="flex flex-col items-center gap-0.5">
              <FileText className="size-5" aria-hidden />
              <span className="text-[10px] font-semibold">{ext}</span>
            </span>
          )}
        </span>
        <span className="block truncate px-2 py-1.5 text-xs font-medium text-zinc-800" title={label.stored ?? label.label}>
          {label.label}
        </span>
      </button>
      {team || outside ? (
        <span className="mt-[5px] flex min-h-4 flex-wrap gap-1">
          {team ? <MiniChip role="team" name={team.name} chip={team.chip} /> : null}
          {outside?.chip ? <MiniChip role="outside" name={outside.name} chip={outside.chip} /> : null}
        </span>
      ) : null}
    </div>
  );
}

// The round a comment was made in, as a round key (a feedback subtask's chip opens that round).
export function roundKeyOfComment(c: FileComment, teamRounds: readonly ApprovalRound[]): string | null {
  if (c.role === "team") {
    // Every team row (a note line, a pin, the round message) carries its request; its round is the one.
    const requestId = c.requestId ?? (c.key.startsWith("team:") ? c.key.slice("team:".length) : null);
    const round = requestId ? teamRounds.find((r) => r.requests.some((q) => q.id === requestId)) : undefined;
    return round ? `team:${round.id}` : null;
  }
  if (c.role === "outside") {
    const reviewId = c.key.split(":")[1];
    return reviewId ? `outside:${reviewId}` : null;
  }
  return null;
}

// A comment on the shown file: an ordinary task comment that starts with the file's stored name. It shows
// in the task's comments at once (a pending row), like the comment box's. Talk dictates into it.
function FileCommentBox({ task, memberId, file, label }: { task: TaskDetail; memberId: string; file: ReviewTabFile; label: string }) {
  const id = useId();
  const [, run] = useServerAction();
  const [draft, setDraftState] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  // The text dictation writes into, kept in step with every change (read outside render only).
  const latest = useRef("");
  const setDraft = (next: string | ((current: string) => string)) => {
    const value = typeof next === "function" ? next(latest.current) : next;
    latest.current = value;
    setDraftState(value);
  };
  const talk = useDictation();
  const { attach } = talk;
  useEffect(
    () =>
      attach(
        textareaTarget(
          () => ref.current,
          () => latest.current,
          (next) => {
            latest.current = next;
            setDraftState(next);
          },
        ),
      ),
    [attach],
  );

  function submit() {
    const text = draft.trim();
    if (!text || talk.listening) return;
    const body = fileCommentBody(file.name, text);
    const tempId = `pending-${crypto.randomUUID()}`;
    addPendingComment({
      tempId,
      taskId: task.id,
      authorId: memberId,
      body,
      createdAt: new Date().toISOString(),
      email: null,
      serverId: null,
      knownIds: task.comments.map((c) => c.id),
    });
    setDraft("");
    run(async () => {
      const result = await addComment(task.id, body);
      if (result.error || !result.commentId) {
        dropPendingComment(tempId);
        setDraft((current) => (current.trim() ? current : text));
      } else {
        settlePendingComment(tempId, result.commentId);
      }
      return result;
    });
  }

  return (
    <div className="mt-3" data-review-comment-box="">
      <label htmlFor={id} className="sr-only">
        Comment on {label}
      </label>
      <div className="flex items-start gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 focus-within:border-accent-500/60 focus-within:shadow-[0_0_0_3px_var(--focus-ring)]">
        <textarea
          ref={ref}
          id={id}
          rows={1}
          value={draft}
          onChange={(e) => {
            if (talk.listening) talk.abandon();
            setDraft(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder="Add a comment on this file"
          className="field-sizing-content max-h-40 min-h-6 flex-1 resize-none border-0 bg-transparent p-0 text-[13px] text-zinc-900 shadow-none outline-none placeholder:text-zinc-500 focus-visible:shadow-none"
        />
        <TalkButton dictation={talk} label={`Dictate a comment on ${label}`} />
        {draft.trim() ? (
          <button type="button" onClick={submit} disabled={talk.listening} aria-label="Post the comment" data-tooltip="Comment (Enter)" className="btn-icon size-6 text-accent-600">
            <Send className="size-3.5" aria-hidden />
          </button>
        ) : null}
      </div>
      <DictationInterim dictation={talk} className="mt-1 px-3" />
    </div>
  );
}
