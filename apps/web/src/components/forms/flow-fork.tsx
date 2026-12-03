"use client";

// Batch 47 (Dec 3, note 13): a question's branches drawn as a flowchart fork. Under the question a small
// fork node, then one column per branch side by side (each starting with its condition), joined by
// connector lines that meet again at "Paths meet here" before the next question. Many columns scroll
// sideways (the strip is a focusable group so keyboards can scroll it too). When the space is narrow (a
// container below 36rem: phones, the editing side at its usual width, a fork inside a column) it falls back
// to the stacked layout: the columns one under another on a branch line, each still headed by its
// condition. Pure CSS (a container query), no measuring. The widths match FORK_STACK_BELOW_REM /
// FORK_COLUMN_MIN_REM in @alhc/core/form-fork (Tailwind needs literal class names).
//
// The columns' contents (the preview's questions, the Questions tab's path blocks with their cards, menus,
// add rows, and drop targets) are the caller's: this only lays them out, so selecting, adding, deleting,
// and dragging inside a branch work exactly as before.

import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, CornerDownRight, GitFork } from "lucide-react";
import { PATHS_MEET_LABEL } from "@alhc/core/form-fork";

// `wide`: give this column more room side by side (the Questions tab, while one of its questions is open).
export type FlowForkColumn = { key: string; content: ReactNode; wide?: boolean };

// The side-by-side tracks: equal columns (a wide one gets more room), then a narrow cell for `after`.
export function forkTracks(columns: { wide?: boolean }[], withAfter: boolean): string {
  const tracks = columns.map((c) => (c.wide ? "minmax(24rem,2fr)" : "minmax(15rem,1fr)"));
  return [...tracks, ...(withAfter ? ["auto"] : [])].join(" ");
}

// How close to an edge (px) a drag has to be to scroll the strip, and how far one dragover scrolls it.
const EDGE_SCROLL_ZONE = 40;
const EDGE_SCROLL_STEP = 24;

// Review fix (batch 47 screenshots): which ends of a sideways strip have more to show (pure, for the tests).
// A column cut off at the right with no sign of a scroll (overlay scrollbars hide) read as a broken layout.
export function stripOverflow(scrollLeft: number, clientWidth: number, scrollWidth: number): { left: boolean; right: boolean } {
  return { left: scrollLeft > 1, right: scrollLeft + clientWidth < scrollWidth - 1 };
}

function useStripOverflow(enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  useEffect(() => {
    const strip = ref.current;
    if (!enabled || !strip) return;
    const update = () => {
      const next = stripOverflow(strip.scrollLeft, strip.clientWidth, strip.scrollWidth);
      setMore((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
    };
    update();
    strip.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(strip);
    if (strip.firstElementChild) observer?.observe(strip.firstElementChild);
    return () => {
      strip.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [enabled]);
  return { ref, more };
}

export function FlowFork({
  forkLabel,
  columns,
  after,
  stripLabel,
  meetLabel = PATHS_MEET_LABEL,
  forkId,
}: {
  forkLabel: ReactNode;
  columns: FlowForkColumn[];
  // After the columns (e.g. "+ Add path", answers on no path).
  after?: ReactNode;
  // The strip's accessible name ("Paths of “What do you need?”").
  stripLabel: string;
  meetLabel?: string;
  // data-fork-of: the question that splits.
  forkId: string;
}) {
  const last = columns.length - 1;
  // 2 columns always fit side by side above the stack width; 3+ may scroll, so the strip takes focus then.
  const mayScroll = columns.length > 2;
  const { ref: stripRef, more } = useStripOverflow(mayScroll);
  const scrollStrip = (direction: 1 | -1) => {
    const strip = stripRef.current;
    if (strip) strip.scrollBy({ left: direction * Math.max(160, strip.clientWidth * 0.8), behavior: "smooth" });
  };
  return (
    <div className="@container/fork min-w-0" data-fork-of={forkId}>
      <div className="flex flex-col items-start @min-[36rem]/fork:items-center">
        <span aria-hidden className="ml-3 block h-2.5 w-0.5 bg-zinc-300 @min-[36rem]/fork:ml-0 @min-[36rem]/fork:w-px" />
        <p
          data-fork-node=""
          className="inline-flex max-w-full items-center gap-1 rounded-full border border-zinc-200 bg-white px-2 py-0.5 text-2xs font-medium text-zinc-600"
        >
          <GitFork className="size-3 shrink-0 text-zinc-400" aria-hidden />
          <span className="min-w-0 truncate">{forkLabel}</span>
        </p>
        <span aria-hidden className="hidden h-2.5 w-px bg-zinc-300 @min-[36rem]/fork:block" />
      </div>
      <div className="relative">
      <div
        ref={stripRef}
        role="group"
        aria-label={stripLabel}
        tabIndex={mayScroll ? 0 : undefined}
        data-fork-strip=""
        onDragOverCapture={(e: DragEvent<HTMLDivElement>) => {
          // Native drag doesn't scroll a sideways strip by itself: nudge it near either edge. Captured before
          // the cards' and add rows' own drop targets (which stop it) and never stopped here.
          const strip = e.currentTarget;
          if (strip.scrollWidth <= strip.clientWidth) return;
          const box = strip.getBoundingClientRect();
          if (e.clientX < box.left + EDGE_SCROLL_ZONE) strip.scrollBy({ left: -EDGE_SCROLL_STEP });
          else if (e.clientX > box.right - EDGE_SCROLL_ZONE) strip.scrollBy({ left: EDGE_SCROLL_STEP });
        }}
        className="ml-3 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 @min-[36rem]/fork:ml-0 @min-[36rem]/fork:snap-x @min-[36rem]/fork:overflow-x-auto @min-[36rem]/fork:overscroll-x-contain @min-[36rem]/fork:scroll-px-1"
      >
        <div
          style={{ "--fork-tracks": forkTracks(columns, Boolean(after)) } as CSSProperties}
          className="flex flex-col gap-2 border-l-2 border-zinc-300 pb-1 pl-4 pt-1 @min-[36rem]/fork:grid @min-[36rem]/fork:grid-cols-[var(--fork-tracks)] @min-[36rem]/fork:gap-3 @min-[36rem]/fork:border-l-0 @min-[36rem]/fork:p-0"
        >
          {columns.map((column, i) => (
            <div key={column.key} data-fork-column={column.key} data-fork-wide={column.wide ? "" : undefined} className="relative flex min-w-0 flex-col @min-[36rem]/fork:snap-start">
              {/* Stacked: the tick from the branch line. Side by side: the rail from the fork and the stub down
                  into the column (and, at the bottom, back out to where the paths meet). */}
              <span aria-hidden className="pointer-events-none absolute -left-[1.15rem] top-4 h-0.5 w-4 bg-zinc-300 @min-[36rem]/fork:hidden" />
              <span
                aria-hidden
                className={`pointer-events-none absolute top-0 hidden h-px bg-zinc-300 @min-[36rem]/fork:block ${i === 0 ? "left-1/2" : "-left-1.5"} ${i === last ? "right-1/2" : "-right-1.5"}`}
              />
              <span aria-hidden className="mx-auto hidden h-3 w-px shrink-0 bg-zinc-300 @min-[36rem]/fork:block" />
              <div className="flex min-w-0 flex-1 flex-col *:flex-1">{column.content}</div>
              <span aria-hidden className="mx-auto hidden h-3 w-px shrink-0 bg-zinc-300 @min-[36rem]/fork:block" />
              <span
                aria-hidden
                className={`pointer-events-none absolute bottom-0 hidden h-px bg-zinc-300 @min-[36rem]/fork:block ${i === 0 ? "left-1/2" : "-left-1.5"} ${i === last ? "right-1/2" : "-right-1.5"}`}
              />
            </div>
          ))}
          {/* Stacked: on the branch line under the columns. Side by side: a narrow last cell, outside the rails. */}
          {after ? (
            <div data-fork-after="" className="flex min-w-0 flex-col items-start gap-2 @min-[36rem]/fork:max-w-48 @min-[36rem]/fork:self-center">
              {after}
            </div>
          ) : null}
        </div>
      </div>
      {/* More columns past an edge: a fade and a button that scrolls the strip (side by side only). */}
      {more.left ? (
        <div data-fork-more="left" className="pointer-events-none absolute inset-y-0 left-0 flex w-10 items-center bg-gradient-to-r from-white to-transparent">
          <button
            type="button"
            onClick={() => scrollStrip(-1)}
            aria-label="Show the paths to the left"
            data-tooltip="More paths"
            className="btn-icon pointer-events-auto size-7 rounded-full border border-zinc-200 bg-white shadow-sm"
          >
            <ChevronLeft className="size-4" />
          </button>
        </div>
      ) : null}
      {more.right ? (
        <div data-fork-more="right" className="pointer-events-none absolute inset-y-0 right-0 flex w-10 items-center justify-end bg-gradient-to-l from-white to-transparent">
          <button
            type="button"
            onClick={() => scrollStrip(1)}
            aria-label="Show the paths to the right"
            data-tooltip="More paths"
            className="btn-icon pointer-events-auto size-7 rounded-full border border-zinc-200 bg-white shadow-sm"
          >
            <ChevronRight className="size-4" />
          </button>
        </div>
      ) : null}
      </div>
      <div className="flex flex-col items-start @min-[36rem]/fork:items-center">
        <span aria-hidden className="hidden h-2.5 w-px bg-zinc-300 @min-[36rem]/fork:block" />
        <p className="flex items-center gap-1.5 pl-0.5 pt-1 text-2xs font-medium text-zinc-500 @min-[36rem]/fork:pl-0 @min-[36rem]/fork:pt-0" data-paths-meet="">
          <CornerDownRight className="size-3.5 text-zinc-400" aria-hidden />
          {meetLabel}
          <span className="sr-only">: the questions below show whichever path was taken</span>
        </p>
      </div>
    </div>
  );
}
