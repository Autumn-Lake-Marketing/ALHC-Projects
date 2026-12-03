// Dec 3 batch 47 (notes 5, 8): the approvals area's reads. Every function takes the caller's ApiContext first
// and reads only through ctx.db (RLS decides); no Next.js here.
import type { ApiContext } from "../core/context";
import { rows } from "../core/db";
import { isUuid } from "../../ids";
import type { TeamPin } from "./model";

// The team approvers' pins on a task's files, every round (approval_round_pins; RLS: the task's Viewers+).
export async function listApprovalRoundPins(ctx: ApiContext, taskId: string): Promise<TeamPin[]> {
  if (!isUuid(taskId)) return [];
  const found = rows(
    await ctx.db
      .from("approval_round_pins")
      .select("id, round_id, request_id, attachment_id, author_id, number, page, x, y, time_seconds, body, created_at")
      .eq("task_id", taskId)
      .order("created_at")
      .order("number"),
    "the approvers' pins",
  );
  return found.map((p) => ({
    id: p.id,
    roundId: p.round_id,
    requestId: p.request_id,
    attachmentId: p.attachment_id,
    authorId: p.author_id,
    number: p.number,
    page: p.page,
    x: p.x,
    y: p.y,
    time: p.time_seconds,
    body: p.body,
    createdAt: p.created_at,
  }));
}
