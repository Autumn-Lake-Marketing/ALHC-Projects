"use client";

import { useState, useSyncExternalStore } from "react";
import { ChevronRight, History } from "lucide-react";
import type { ApprovalRound, TaskDetail } from "@alhc/core/api/task-pane/model";
import type { RoundTone } from "@alhc/core/review-tab";
import {
  versionOutcomeWord,
  versionTimeline,
  type VersionFile,
  type VersionOutcome,
  type VersionPoint,
} from "@alhc/core/version-timeline";
import { AssetThumb } from "./asset-thumb";
import { RoleTag } from "./approval-track";
import { useOpenInReview } from "./review-focus";
import { useOutsideRounds } from "./use-outside-rounds";

// Batch 47 (note 10): the approval history as thumbnails and a vertical version timeline, modeled on
// Internal DAM's file page (VersionList): a compact strip of each round's first file on top, then a line
// down the left with one point per round — its files, "Round N · vN", who sent it and when, and each
// reviewer's answer (the blue Team approver / amber Outside reviewer tag). A row opens that round in the
// Review tab (`onOpen`). The decision notes themselves live in the Review tab (feedback first, with
// Create subtask), not here.

const noop = () => () => {};

function LocalDay({ iso }: { iso: string }) {
  const ready = useSyncExternalStore(noop, () => true, () => false);
  if (!ready) return <time dateTime={iso} />;
  return <time dateTime={iso}>{new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</time>;
}

const TONE_TEXT: Record<RoundTone, string> = {
  blue: "text-accent-700",
  amber: "text-amber-700",
  green: "text-green-700",
  red: "text-red-700",
  grey: "text-zinc-500",
};

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

// Up to three of a round's files, stacked; "+N" for the rest; a removed file is a dashed tile.
function PointThumbs({ files, size = "row" }: { files: VersionFile[]; size?: "row" | "strip" }) {
  const box = size === "row" ? "h-10 w-14" : "h-9 w-12";
  if (!files.length) {
    return <span aria-hidden className={`${box} shrink-0 rounded border border-dashed border-zinc-300 bg-white`} />;
  }
  const shown = files.slice(0, 3);
  return (
    <span className="relative flex shrink-0 items-center" aria-hidden data-version-thumbs={files.length}>
      {shown.map((f, i) =>
        f.removed ? (
          <span key={f.id} className={`${box} ${i ? "-ml-8 ring-2 ring-white" : ""} rounded border border-dashed border-zinc-300 bg-zinc-50`} />
        ) : (
          <AssetThumb
            key={f.id}
            fileId={f.id}
            fileName={f.name}
            contentType={f.contentType}
            className={`${box} rounded ${i ? "-ml-8 ring-2 ring-white" : ""}`}
            iconClassName="size-5"
          />
        ),
      )}
      {files.length > 3 ? (
        <span className="absolute -right-1.5 -bottom-1 rounded-full bg-zinc-800 px-1 text-[10px] leading-4 font-semibold text-white">
          +{files.length - 3}
        </span>
      ) : null}
    </span>
  );
}

function OutcomeLine({
  outcome,
  nameOf,
  memberId,
}: {
  outcome: VersionOutcome;
  nameOf: (id: string | null) => string;
  memberId: string;
}) {
  const who =
    outcome.role === "outside" ? outcome.name : outcome.personId === memberId ? "You" : firstName(nameOf(outcome.personId));
  const word = versionOutcomeWord(outcome, outcome.handoffTo ? nameOf(outcome.handoffTo) : null);
  const notes = outcome.feedbackCount ? ` · ${outcome.feedbackCount} ${outcome.feedbackCount === 1 ? "note" : "notes"}` : "";
  return (
    <span
      className="inline-flex max-w-full items-center gap-1 text-[11px] leading-4 text-zinc-600"
      title={outcome.handoffNote ? `“${outcome.handoffNote}”` : undefined}
      data-version-outcome={outcome.role}
      data-version-outcome-status={outcome.status}
    >
      <RoleTag role={outcome.role} small />
      <span className="truncate">
        <span className="font-medium text-zinc-800">{who}</span> · {word}
        {notes}
      </span>
      {outcome.handoffNote ? <span className="sr-only">. Their note: “{outcome.handoffNote}”</span> : null}
    </span>
  );
}

// The Team approver block's "History · N rounds" (inside its details): the timeline over the team's rounds,
// with the outside reviewer's answers folded in once the history is opened (they load then). A point opens
// its round in the task's Review tab.
export function ApprovalHistoryTimeline({
  task,
  rounds,
  nameOf,
  memberId,
}: {
  task: Pick<TaskDetail, "id" | "commentTotal" | "attachments" | "externalReview">;
  rounds: ApprovalRound[];
  nameOf: (id: string | null) => string;
  memberId: string;
}) {
  const [open, setOpen] = useState(false);
  const hasOutside = Boolean(task.externalReview?.latest);
  const outside = useOutsideRounds(task, open && hasOutside);
  const openInReview = useOpenInReview();
  const points = versionTimeline(rounds, outside ?? [], task.attachments, (id) => nameOf(id));
  return (
    <details
      className="group/history mt-2.5 border-t border-zinc-200 pt-2"
      data-approval-history=""
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-zinc-600 hover:text-zinc-900 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 transition-transform group-open/history:rotate-90" aria-hidden />
        <History className="size-3.5" aria-hidden />
        History · {rounds.length} {rounds.length === 1 ? "round" : "rounds"}
      </summary>
      <div className="mt-2">
        <VersionTimeline
          points={points}
          nameOf={nameOf}
          memberId={memberId}
          loading={open && hasOutside && outside === undefined}
          onOpen={(p) =>
            openInReview({ taskId: task.id, roundKey: p.key, attachmentId: p.files.find((f) => !f.removed)?.id ?? null })
          }
        />
      </div>
    </details>
  );
}

export function VersionTimeline({
  points,
  viewingKey = null,
  onOpen,
  nameOf,
  memberId,
  loading = false,
  strip = true,
}: {
  points: VersionPoint[];
  // The round the Review tab shows (aria-current), if any.
  viewingKey?: string | null;
  onOpen: (point: VersionPoint) => void;
  nameOf: (id: string | null) => string;
  memberId: string;
  // The outside reviewer's rounds are still loading (a skeleton row under the points).
  loading?: boolean;
  // The compact thumbnail strip above (off where the files are already on screen).
  strip?: boolean;
}) {
  if (!points.length && !loading) return <p className="text-xs text-zinc-500">No rounds yet.</p>;
  const sentBy = (id: string | null) => (id ? (id === memberId ? "you" : nameOf(id)) : null);
  return (
    <div className="min-w-0" data-version-history="">
      {strip && points.length > 1 ? (
        <ul className="mb-2 flex gap-1.5 overflow-x-auto pb-1" aria-label="Versions" data-version-strip="">
          {points.map((p) => (
            <li key={p.key} className="shrink-0">
              <button
                type="button"
                tabIndex={-1}
                onClick={() => onOpen(p)}
                aria-label={`Open round ${p.round}, version ${p.version}, in the Review tab`}
                data-tooltip={`Round ${p.round} · v${p.version}`}
                aria-current={p.key === viewingKey ? "true" : undefined}
                className={`block rounded-md p-0.5 ${p.key === viewingKey ? "ring-2 ring-accent-500" : "hover:bg-zinc-100"}`}
              >
                <PointThumbs files={p.files} size="strip" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <ol className="version-timeline" aria-label="Approval history" data-version-timeline="">
        {points.map((p) => {
          const by = sentBy(p.sentBy);
          return (
            <li
              key={p.key}
              className="version-timeline-item"
              data-current={p.current ? "" : undefined}
              data-tone={p.tone}
              data-version-point={p.key}
            >
              <span className="version-timeline-dot" aria-hidden />
              <button
                type="button"
                className="version-timeline-row"
                aria-current={p.key === viewingKey ? "true" : undefined}
                onClick={() => onOpen(p)}
              >
                {/* No aria-label: the row's own words (outcomes, hand-off notes) are what it says. */}
                <span className="sr-only">Open in the Review tab: </span>
                <PointThumbs files={p.files} />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] font-semibold text-zinc-900">
                    <span className="shrink-0 tabular-nums">
                      Round {p.round} · v{p.version}
                    </span>
                    {p.current ? <span className="chip shrink-0">Current</span> : null}
                    <span className={`text-xs font-medium ${TONE_TEXT[p.tone]}`} data-version-status="">
                      {p.status}
                    </span>
                  </span>
                  <span className="block truncate text-xs text-zinc-500">
                    {by ? `Sent by ${by} · ` : "Sent "}
                    <LocalDay iso={p.sentAt} />
                    {p.finalText ? ` · “${p.finalText}”` : ""}
                  </span>
                  {p.outcomes.length ? (
                    <span className="mt-1 flex flex-wrap gap-x-2.5 gap-y-1">
                      {p.outcomes.map((o) => (
                        <OutcomeLine key={o.key} outcome={o} nameOf={nameOf} memberId={memberId} />
                      ))}
                    </span>
                  ) : null}
                  {p.moreSteps ? <span className="mt-0.5 block text-[11px] text-zinc-500">{p.moreSteps}</span> : null}
                  {p.acknowledgedAt ? (
                    <span className="mt-0.5 block text-[11px] text-zinc-400" data-version-acknowledged="">
                      Feedback marked received · <LocalDay iso={p.acknowledgedAt} />
                    </span>
                  ) : null}
                </span>
                <ChevronRight className="size-4 shrink-0 text-zinc-400" aria-hidden />
              </button>
            </li>
          );
        })}
        {loading ? (
          <li className="version-timeline-item" aria-hidden data-version-loading="">
            <span className="version-timeline-dot" />
            <span className="flex items-center gap-3 p-2">
              <span className="skeleton h-10 w-14 rounded" />
              <span className="skeleton h-4 w-40 rounded" />
            </span>
          </li>
        ) : null}
      </ol>
    </div>
  );
}
