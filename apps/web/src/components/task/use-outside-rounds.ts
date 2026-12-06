"use client";

import { useEffect, useState } from "react";
import type { TaskDetail } from "@alhc/core/api/task-pane/model";
import type { TaskReviewRound } from "@alhc/core/review-checks";
import { loadTaskReviews } from "@/lib/actions/reviews";
import { reviewsReloaded, useReviewEvents } from "./review-events";

// The outside reviewer's rounds (files, pins), as the Reviews tab reads them; reloaded after a review is
// sent, sent again, or withdrawn in this browser (review-events.ts), and when the task changes. Shared by
// the Review tab and the Team approver block's history (batch 47: loaded there only once it's opened).
// undefined = loading, null = couldn't load (and nothing loaded before).
export function useOutsideRounds(
  task: Pick<TaskDetail, "id" | "commentTotal" | "attachments">,
  enabled: boolean,
  initial?: TaskReviewRound[],
): TaskReviewRound[] | null | undefined {
  const [rounds, setRounds] = useState<TaskReviewRound[] | null | undefined>(undefined);
  const { version } = useReviewEvents(task.id);
  const attachmentCount = task.attachments.length;
  useEffect(() => {
    if (!enabled || initial) return;
    let live = true;
    const startedAt = version;
    loadTaskReviews(task.id)
      .then((loaded) => {
        if (!live) return;
        setRounds(loaded ?? []);
        reviewsReloaded(task.id, startedAt);
      })
      // A failed reload keeps what's on screen (the reviewer's pins don't vanish); nothing loaded yet = say so.
      .catch(() => live && setRounds((current) => current ?? null));
    return () => {
      live = false;
    };
  }, [task.id, task.commentTotal, attachmentCount, version, enabled, initial]);
  if (initial) return initial;
  // Not wanted (yet): what was loaded before, else nothing.
  return enabled ? rounds : (rounds ?? []);
}
