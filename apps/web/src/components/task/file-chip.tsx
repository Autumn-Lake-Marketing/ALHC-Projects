"use client";

import type { KeyboardEvent, MouseEvent } from "react";
import { previewKind } from "@alhc/core/attachment-preview";
import { reviewFileLabel } from "@alhc/core/review-tab";
import { AssetThumb } from "./asset-thumb";
import { FileTypeIcon } from "./file-type-icon";
import { useOpenInReview } from "./review-focus";

// Batch 47 (notes 6a, 9, 10): the one clickable file chip. In a comment ("<file>: feedback"), a task's
// name (a subtask made from feedback on the file), and the approval history, a plain click opens the file
// in its task's Review tab — the round it was sent in, with the comment or pin it's about lit up
// (review-focus.ts). It's a real link to the file, so ⌘ / Ctrl / Shift / middle click (and no JavaScript)
// still open the file itself in a new tab. Without a task (`taskId` null: the /approve page) it opens the
// file, as before.

// Nov 5 note 166: drawn like the person chips in a name.
export const TITLE_ASSET_CHIP =
  "inline-flex max-w-full items-baseline gap-1 rounded bg-zinc-100 px-1 font-medium text-zinc-800 decoration-zinc-400 hover:bg-zinc-200 hover:underline";

// Where a file chip's link goes: images and PDFs open in the browser's viewer, anything else downloads.
export function assetChipHref(asset: { id: string; name: string; contentType?: string | null }): string {
  return previewKind(asset.name, asset.contentType ?? null) ? `/attachments/${asset.id}?preview=1` : `/attachments/${asset.id}`;
}

export type FileChipFile = { id: string; name: string; contentType?: string | null };

export function fileChipLabel(name: string, inReview: boolean): string {
  return inReview ? `Open ${name} in the Review tab` : `Open ${name}`;
}

const modified = (e: MouseEvent | KeyboardEvent) => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;

export function FileChip({
  file,
  taskId,
  roundKey = null,
  highlightKey = null,
  text,
  nested = false,
  thumb = false,
  className = "",
  dataTitleAsset = false,
}: {
  file: FileChipFile;
  // The task whose Review tab shows the file; null = open the file itself.
  taskId: string | null;
  roundKey?: string | null;
  highlightKey?: string | null;
  // What the chip says (defaults to the file's readable name).
  text?: string;
  // Inside a row's link or button: a span (the row keeps one tab stop), never a nested link.
  nested?: boolean;
  // A tiny picture of the file instead of its type icon.
  thumb?: boolean;
  className?: string;
  // Kept on chips in task names (data-title-asset), which the older tests and styles look for.
  dataTitleAsset?: boolean;
}) {
  const openInReview = useOpenInReview();
  const href = assetChipHref(file);
  const label = fileChipLabel(file.name, Boolean(taskId));
  const shown = text ?? reviewFileLabel(file.name, 0, file.contentType ?? null).label;

  function open(e: MouseEvent | KeyboardEvent) {
    if (!taskId) {
      if (nested) {
        e.preventDefault();
        e.stopPropagation();
        window.open(href, "_blank", "noopener,noreferrer");
      }
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    openInReview({ taskId, attachmentId: file.id, roundKey, highlightKey });
  }

  const body = (
    <>
      {thumb ? (
        <AssetThumb fileId={file.id} fileName={file.name} contentType={file.contentType ?? null} className="size-4 self-center" iconClassName="size-3" />
      ) : (
        <FileTypeIcon fileName={file.name} contentType={file.contentType ?? null} className="size-[0.9em] shrink-0 self-center" />
      )}
      <span className="truncate">{shown}</span>
    </>
  );
  const data = {
    "data-file-chip": file.id,
    "data-file-chip-task": taskId ?? undefined,
    "data-title-asset": dataTitleAsset ? file.id : undefined,
  };

  if (nested) {
    return (
      <span
        role="link"
        tabIndex={-1}
        {...data}
        title={label}
        aria-label={label}
        onClick={(e) => {
          if (taskId && modified(e)) {
            e.preventDefault();
            e.stopPropagation();
            window.open(href, "_blank", "noopener,noreferrer");
            return;
          }
          open(e);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") open(e);
        }}
        className={`cursor-pointer ${TITLE_ASSET_CHIP} ${className}`}
      >
        {body}
      </span>
    );
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      {...data}
      title={label}
      aria-label={label}
      onClick={(e) => {
        // A modified or middle click keeps the link: the file in a new tab.
        if (modified(e) || e.button !== 0) {
          e.stopPropagation();
          return;
        }
        open(e);
      }}
      className={`${TITLE_ASSET_CHIP} ${className}`}
    >
      {body}
    </a>
  );
}
