"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Download, SquareCheck, X } from "lucide-react";
import { useClosesPopovers } from "@/components/overlay-registry";
import { prefetchPdf, ReviewViewer, warmPdf } from "@/components/review/review-viewer";
import { FileTypeIcon } from "@/components/task/file-type-icon";
import { requestPreviewThumbnail } from "@/lib/preview-thumbnails";
import type { SignedFileLink } from "@alhc/core/api/attachments/model";
import { formatBytes } from "@alhc/core/attachments";
import { forgetAttachmentLink, getAttachmentLink, peekAttachmentLink, type LinkMode } from "@alhc/core/query/attachment-links";
import { reviewMediaKind } from "@alhc/core/review-checks";

// Nov 18 notes (batch 44, item 7): a file opens right where it's clicked, in an overlay over the page —
// never a new tab. Images, PDFs (the app's own PDF renderer, as on the Reviews tab: pages drawn in this
// page, so Esc and ← / → always reach the overlay, which a browser PDF viewer in a frame would keep), and
// videos (the browser's player) show inline through the same RLS-checked /attachments/<id> route as
// everywhere else; any other file gets a card with its name, size, and a Download button. ← / → move
// between the files, Esc closes, and focus goes back to whatever opened it.
//
// Batch 47 (note 17): fast PDFs. Files are opened through signed links kept in memory until shortly before
// they expire (query/attachment-links.ts: GET /attachments/<id>?json=1), so reopening a file or going back
// to one is served by the browser's cache; a PDF shows its stored first-page thumbnail at once (drawn once,
// on upload or the first time it's opened here) while pdf.js reads only page 1's part of the file (byte
// ranges) and draws it; the next and previous files are fetched ahead; the Files page warms pdf.js and its
// worker while it's idle and when the pointer rests on a file (warmPdfViewer, warmFilePreview).

export type PreviewFile = {
  id: string;
  fileName: string;
  contentType: string | null;
  sizeBytes: number | null;
  // Its task (batch 47: a PDF without a first-page thumbnail asks for one to be drawn for it).
  taskId?: string;
  // Where the file belongs (the Files page: its task), shown as a link in the header.
  context?: { label: string; href: string } | null;
};

// The app's own route for every file (RLS-checked, short-lived signed links).
const fileUrl = (id: string, mode: "preview" | "media" | "download") =>
  mode === "download" ? `/attachments/${id}?download` : mode === "media" ? `/attachments/${id}?media=1` : `/attachments/${id}?preview=1`;

const NEIGHBOUR_DELAY_MS = 150;

const BUTTON =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-zinc-200 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-white";

const noop = () => undefined;
const preloaded = new Set<string>();
function preloadImage(url: string) {
  if (preloaded.has(url) || typeof Image === "undefined") return;
  preloaded.add(url);
  const img = new Image();
  img.decoding = "async";
  img.src = url;
}

// Loads pdf.js and starts its worker (the Files page, when it's idle with PDFs listed).
export function warmPdfViewer(): void {
  warmPdf().catch(noop);
}

// A PDF's first page is read ahead only for files up to this size: for a bigger one whose page dictionaries
// are spread through the file, pdf.js would read most of it, so it gets only its links and thumbnail.
export const DEEP_PREFETCH_MAX_BYTES = 8 * 1024 * 1024;

// Gets a file ready to preview before it's opened: its signed links, its thumbnail, and for a PDF pdf.js,
// the worker, and (deep, small enough) the document's first page. The Files page calls it when the pointer
// rests on a file; the overlay for the next and previous files once the one on screen is drawn.
export function warmFilePreview(file: PreviewFile, { deep = true }: { deep?: boolean } = {}): void {
  const plan = previewPrefetchPlan(file, deep);
  if (plan.pdfjs) warmPdfViewer();
  for (const mode of plan.images) {
    getAttachmentLink(file.id, mode)
      .then((link) => link && preloadImage(link.url))
      .catch(noop);
  }
  if (plan.firstPage) {
    getAttachmentLink(file.id, "media")
      .then((link) => (link ? prefetchPdf({ id: file.id, src: fileUrl(file.id, "media"), fastSrc: link.url }) : undefined))
      .catch(noop);
  }
}

// What getting a file ready means (pure, for the tests): pdf.js for a PDF, the pictures to fetch ahead (a
// PDF's thumbnail, an image itself), and whether to open the PDF and read its first page.
export function previewPrefetchPlan(
  file: Pick<PreviewFile, "fileName" | "contentType" | "sizeBytes">,
  deep = true,
): { pdfjs: boolean; images: LinkMode[]; firstPage: boolean } {
  const kind = reviewMediaKind(file.fileName, file.contentType);
  if (kind === "pdf") {
    return { pdfjs: true, images: ["thumb"], firstPage: deep && (file.sizeBytes ?? 0) <= DEEP_PREFETCH_MAX_BYTES };
  }
  if (kind === "image") return { pdfjs: false, images: ["preview"], firstPage: false };
  return { pdfjs: false, images: [], firstPage: false };
}

// A file's signed link from the cache, else asked for: undefined while asking, null when there is none.
function useFileLink(id: string, mode: LinkMode, enabled = true): SignedFileLink | null | undefined {
  const [link, setLink] = useState<SignedFileLink | null | undefined>(() => (enabled ? peekAttachmentLink(id, mode) : null));
  useEffect(() => {
    if (!enabled || link !== undefined) return;
    let live = true;
    getAttachmentLink(id, mode)
      .then((found) => live && setLink(found))
      .catch(() => live && setLink(null));
    return () => {
      live = false;
    };
  }, [id, mode, enabled, link]);
  return enabled ? link : null;
}

// Which way an arrow key moves through `total` files from `index` (wrapping), or null for other keys.
export function previewStep(key: string, index: number, total: number): number | null {
  if (total < 2) return null;
  if (key === "ArrowLeft") return (index - 1 + total) % total;
  if (key === "ArrowRight") return (index + 1) % total;
  return null;
}

export function FilePreviewOverlay({
  files,
  index,
  onIndex,
  onClose,
}: {
  files: PreviewFile[];
  index: number;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const handlers = useRef({ onIndex, onClose, index, total: files.length });
  useEffect(() => {
    handlers.current = { onIndex, onClose, index, total: files.length };
  });
  useClosesPopovers();

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    function onKey(e: KeyboardEvent) {
      const dialog = dialogRef.current;
      if (!dialog) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        handlers.current.onClose();
        return;
      }
      // A focused video keeps its own arrow keys (seeking).
      if (e.target instanceof HTMLVideoElement) return;
      const next = previewStep(e.key, handlers.current.index, handlers.current.total);
      if (next !== null) {
        e.preventDefault();
        e.stopPropagation();
        handlers.current.onIndex(next);
        return;
      }
      if (e.key === "Tab") {
        const focusable = Array.from(dialog.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), video[controls]"));
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (!dialog.contains(active)) {
          e.preventDefault();
          first.focus();
        } else if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = overflow;
      opener?.focus({ preventScroll: true });
    };
  }, []);

  const file = files[Math.min(Math.max(index, 0), files.length - 1)];
  // Batch 47 (note 17): once the file on screen is shown (a PDF's page 1 drawn, an image loaded), the next
  // and previous files are fetched ahead, so → and ← show them at once without slowing this one down.
  const [readyId, setReadyId] = useState<string | null>(null);
  const shownReady = Boolean(file) && readyId === file?.id;
  const neighbours = files.length < 2 ? [] : [files[(index + 1) % files.length], files[(index - 1 + files.length) % files.length]];
  const neighbourKey = neighbours.map((f) => f.id).join(",");
  useEffect(() => {
    if (!neighbourKey || !shownReady) return;
    const timer = setTimeout(() => {
      for (const f of new Map(neighbours.map((n) => [n.id, n])).values()) warmFilePreview(f);
    }, NEIGHBOUR_DELAY_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the neighbours are the ids (the list is rebuilt each render)
  }, [neighbourKey, shownReady]);

  if (!file) return null;
  const several = files.length > 1;
  const kind = reviewMediaKind(file.fileName, file.contentType);

  return createPortal(
    <div className="ui-anim-fade-in fixed inset-0 z-50 flex flex-col bg-zinc-950/90" onMouseDown={onClose} data-file-preview="">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={several ? `${titleId}-position` : undefined}
        onMouseDown={(e) => e.stopPropagation()}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="flex h-bar shrink-0 items-center gap-2 px-3 text-sm text-zinc-200 sm:px-4">
          <FileTypeIcon fileName={file.fileName} contentType={file.contentType} className="size-4 shrink-0 text-zinc-400" />
          <h2 id={titleId} className="min-w-0 flex-1 truncate font-medium text-white">
            {file.fileName}
          </h2>
          {several ? (
            <span id={`${titleId}-position`} className="shrink-0 text-xs tabular-nums text-zinc-400" aria-live="polite">
              {index + 1} of {files.length}
            </span>
          ) : null}
          {file.context ? (
            <Link
              href={file.context.href}
              onClick={onClose}
              className="hidden h-8 max-w-56 shrink-0 items-center gap-1.5 rounded-md px-2 text-zinc-200 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-white sm:inline-flex"
              data-tooltip="Open the task"
            >
              <SquareCheck className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{file.context.label}</span>
            </Link>
          ) : null}
          <a
            href={fileUrl(file.id, "download")}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-zinc-200 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-white"
          >
            <Download className="size-4" aria-hidden />
            <span className="max-sm:sr-only">Download</span>
          </a>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close preview" data-tooltip="Close (Esc)" className={BUTTON}>
            <X className="size-5" aria-hidden />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 items-center gap-1 px-1 pb-3 sm:gap-2 sm:px-4 sm:pb-4">
          {several ? (
            <button type="button" onClick={() => onIndex((index - 1 + files.length) % files.length)} aria-label="Previous file" data-tooltip="Previous (←)" className={BUTTON}>
              <ChevronLeft className="size-6" aria-hidden />
            </button>
          ) : null}
          <div
            className="flex h-full min-w-0 flex-1 items-center justify-center"
            onMouseDown={(e) => {
              // The dark area around the file closes, like an overlay.
              if (e.target === e.currentTarget) onClose();
            }}
            data-file-preview-kind={kind ?? "other"}
          >
            <PreviewBody key={file.id} file={file} kind={kind} onReady={() => setReadyId(file.id)} />
          </div>
          {several ? (
            <button type="button" onClick={() => onIndex((index + 1) % files.length)} aria-label="Next file" data-tooltip="Next (→)" className={BUTTON}>
              <ChevronRight className="size-6" aria-hidden />
            </button>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function PreviewBody({ file, kind, onReady }: { file: PreviewFile; kind: ReturnType<typeof reviewMediaKind>; onReady: () => void }) {
  const [broken, setBroken] = useState(false);
  // Videos and cards are "shown" at once; images when loaded; PDFs when page 1 is drawn.
  const readyRef = useRef(onReady);
  useEffect(() => {
    readyRef.current = onReady;
  });
  useEffect(() => {
    if (kind !== "image" && kind !== "pdf") readyRef.current();
  }, [kind]);
  // Images: the cached signed link (the browser's cache serves it again), else the route.
  const [linkFailed, setLinkFailed] = useState(false);
  const imageLink = useFileLink(file.id, "preview", kind === "image" && !linkFailed);
  if (kind === "image" && !broken) {
    if (imageLink === undefined) return <p role="status" className="text-sm text-zinc-400">Loading…</p>;
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed URL of the private bucket
      <img
        src={imageLink?.url ?? fileUrl(file.id, "preview")}
        alt={file.fileName}
        onLoad={() => readyRef.current()}
        onError={() => {
          if (imageLink) {
            forgetAttachmentLink(file.id, "preview");
            setLinkFailed(true);
          } else {
            setBroken(true);
            readyRef.current();
          }
        }}
        className="max-h-full max-w-full rounded object-contain"
      />
    );
  }
  if (kind === "pdf") return <PdfPreview file={file} onReady={() => readyRef.current()} />;
  if (kind === "video" && !broken) {
    return (
      <video
        src={fileUrl(file.id, "media")}
        controls
        playsInline
        onError={() => setBroken(true)}
        className="max-h-full max-w-full rounded bg-black"
      />
    );
  }
  return (
    <div className="flex w-full max-w-sm flex-col items-center gap-3 rounded-lg bg-white px-6 py-8 text-center shadow-xl" data-file-preview-card="">
      <span className="inline-flex size-14 items-center justify-center rounded-xl bg-zinc-100 text-zinc-500">
        <FileTypeIcon fileName={file.fileName} contentType={file.contentType} className="size-7" />
      </span>
      <div className="min-w-0 max-w-full">
        <p className="truncate text-sm font-semibold text-zinc-900" title={file.fileName}>
          {file.fileName}
        </p>
        <p className="mt-0.5 text-xs text-zinc-500">
          {file.sizeBytes !== null ? formatBytes(file.sizeBytes) : null}
          {file.sizeBytes !== null ? " · " : ""}
          {broken ? "This file couldn’t be shown here." : "No preview for this kind of file."}
        </p>
      </div>
      <a href={fileUrl(file.id, "download")} className="btn-primary h-9 px-4">
        <Download className="size-4" aria-hidden />
        Download
      </a>
    </div>
  );
}

// Batch 47 (note 17): a PDF opens on its signed link (byte ranges straight from Storage) with its stored
// first-page thumbnail in page 1's place until pdf.js has drawn it. A PDF with no thumbnail yet gets one drawn
// for next time.
function PdfPreview({ file, onReady }: { file: PreviewFile; onReady: () => void }) {
  // pdf.js and its worker start loading now, beside the link requests (a cold open used to wait for the
  // link before it even began loading pdf.js).
  useEffect(() => warmPdfViewer(), []);
  const media = useFileLink(file.id, "media");
  const thumb = useFileLink(file.id, "thumb");
  useEffect(() => {
    if (thumb === null) requestPreviewThumbnail(file.taskId, file.id);
  }, [thumb, file.taskId, file.id]);
  return (
    <div className="h-full w-full max-w-4xl overflow-y-auto overscroll-contain rounded bg-zinc-100 p-3 sm:p-4" data-file-preview-pdf="">
      {media === undefined ? (
        <p role="status" className="py-12 text-center text-sm text-zinc-500">
          Loading the PDF…
        </p>
      ) : (
        <ReviewViewer
          file={{ id: file.id, name: file.fileName, contentType: file.contentType, src: fileUrl(file.id, "media"), fastSrc: media?.url, thumbSrc: thumb?.url, downloadHref: fileUrl(file.id, "download") }}
          pins={[]}
          activePin={null}
          onReady={onReady}
        />
      )}
    </div>
  );
}
