"use client";

import { useEffect, useRef } from "react";
import { useTaskOpener } from "@/components/shell/right-panel";

// Batch 47 (notes 6a, 9, 10): "open this file in the Review tab". A file chip (in a comment, a task's name,
// the approval history) asks the task's pane to switch to its Review tab and show the file — the round it
// was sent in, and the comment or pin it's about, lit up. The pane may not be mounted yet (a feedback
// subtask's chip opens its parent's pane, which loads first), so the request waits here for a short while,
// like approval-action.ts, and the pane takes it when it mounts; an open pane hears it through the event.

export type ReviewFocus = {
  // The task whose Review tab shows the file.
  taskId: string;
  attachmentId: string | null;
  // "team:<round id>" / "outside:<review id>" (null = the latest round).
  roundKey?: string | null;
  // "comment:<comment id>" / "team:<request id>" / outsidePinKey(review id, pin number).
  highlightKey?: string | null;
};

const REVIEW_FOCUS_EVENT = "alhc:review-focus";
// A request no pane picked up by then (another task was opened meanwhile) is forgotten.
export const REVIEW_FOCUS_FRESH_MS = 20_000;

let pending: (ReviewFocus & { at: number }) | null = null;

export function requestReviewFocus(focus: ReviewFocus): void {
  pending = { ...focus, at: Date.now() };
  if (typeof window !== "undefined") window.dispatchEvent(new Event(REVIEW_FOCUS_EVENT));
}

// The request for `taskId`, if one is waiting (and still fresh); taking it clears it.
export function takeReviewFocus(taskId: string, now = Date.now()): ReviewFocus | null {
  if (!pending || pending.taskId !== taskId) return null;
  const { at, ...focus } = pending;
  pending = null;
  return now - at > REVIEW_FOCUS_FRESH_MS ? null : focus;
}

// The pane: runs `onFocus` for a request about its task (now, or whenever one comes).
export function useReviewFocusListener(taskId: string, onFocus: (focus: ReviewFocus) => void): void {
  const handler = useRef(onFocus);
  useEffect(() => {
    handler.current = onFocus;
  });
  useEffect(() => {
    const check = () => {
      const focus = takeReviewFocus(taskId);
      if (focus) handler.current(focus);
    };
    check();
    window.addEventListener(REVIEW_FOCUS_EVENT, check);
    return () => window.removeEventListener(REVIEW_FOCUS_EVENT, check);
  }, [taskId]);
}

// File chips: open the task's pane if it isn't the open one, then its Review tab on the file.
export function useOpenInReview(): (focus: ReviewFocus) => void {
  const { openTaskId, openTask } = useTaskOpener();
  return (focus: ReviewFocus) => {
    if (openTaskId() !== focus.taskId) openTask(focus.taskId);
    requestReviewFocus(focus);
  };
}
