"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Download, FileQuestion, MessageSquarePlus } from "lucide-react";
import { reviewMediaKind, timeLabel } from "@alhc/core/review-checks";
import { timeScaleTicks } from "@alhc/core/review-portal";
import { LINK_MARGIN_MS } from "@alhc/core/query/attachment-links";

// Oct 26 notes (batch 3): one file of a review, in full quality, with its pins. Shared by the public review
// page (where clicking adds a pin) and the task's Reviews tab (read-only).
//   * Images: click a point to pin it (x, y from 0 to 1 of the image).
//   * PDFs: every page drawn by pdf.js (loaded only when a PDF is shown; page 1 first, the rest as they come
//     into view: batch 47); click a point on a page.
//   * Videos: the browser's player; "Comment at 0:12" pins the moment; markers under the player seek to
//     theirs (and so does picking a pin in the list).
//   * Anything else: a download.

export type ViewerPin = {
  key: string;
  number: number;
  page: number | null;
  x: number | null;
  y: number | null;
  time: number | null;
  body: string;
  // Dec 3 batch 47: whose pin it is (amber = the outside reviewer, blue = a team approver, dashed blue = the
  // approver's own pin not sent yet). Without a tone, the review page's own look.
  tone?: "outside" | "team" | "draft";
};
export type PinPlace = { page?: number | null; x?: number | null; y?: number | null; time?: number | null };
// `label`: the name to show and read out when the stored name isn't a person's (batch 46: a storage hash);
// `name` still decides the kind of file.
// Batch 47 (note 17), PDFs only: `fastSrc` = a signed link straight to Storage (byte ranges: only the parts
// of the file a page needs are read), tried before `src`; `thumbSrc` = the stored first-page thumbnail,
// shown until page 1 is drawn.
export type ViewerFile = {
  id: string;
  name: string;
  label?: string;
  contentType: string | null;
  src: string;
  downloadHref: string;
  fastSrc?: string;
  thumbSrc?: string;
};

const PIN =
  "absolute z-10 flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white text-xs font-semibold text-white shadow-md focus-visible:outline-2 focus-visible:outline-accent-500";

function pinClass(active: boolean, tone?: ViewerPin["tone"]) {
  if (tone === "team") return `${PIN} ${active ? "bg-accent-800 ring-2 ring-accent-300" : "bg-accent-700 hover:bg-accent-800"}`;
  if (tone === "draft") {
    return `${PIN} border-dashed ${active ? "bg-accent-700 ring-2 ring-accent-300" : "bg-accent-500 hover:bg-accent-600"}`;
  }
  if (tone === "outside") return `${PIN} ${active ? "bg-amber-700 ring-2 ring-amber-300" : "bg-amber-500 hover:bg-amber-600"}`;
  return `${PIN} ${active ? "bg-amber-500 ring-2 ring-amber-300" : "bg-accent-600 hover:bg-accent-700"}`;
}

// Where in an element a click landed, from 0 to 1 each way.
function placeOf(e: MouseEvent<HTMLElement>) {
  const rect = e.currentTarget.getBoundingClientRect();
  const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
  return { x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 };
}

export function ReviewViewer({
  file,
  pins,
  activePin,
  onPick,
  onSelectPin,
  onReady,
}: {
  file: ViewerFile;
  pins: ViewerPin[];
  activePin: string | null;
  // Set on the review page while feedback can still be given: a click (or "Comment at …") adds a pin.
  onPick?: (place: PinPlace) => void;
  onSelectPin?: (key: string) => void;
  // Batch 47 (note 17), PDFs: page 1 is drawn (the Files preview then fetches the next files ahead).
  onReady?: () => void;
}) {
  const kind = reviewMediaKind(file.name, file.contentType);
  if (kind === "image") return <ImageView file={file} pins={pins} activePin={activePin} onPick={onPick} onSelectPin={onSelectPin} />;
  if (kind === "pdf") return <PdfView file={file} pins={pins} activePin={activePin} onPick={onPick} onSelectPin={onSelectPin} onReady={onReady} />;
  if (kind === "video") return <VideoView file={file} pins={pins} activePin={activePin} onPick={onPick} onSelectPin={onSelectPin} />;
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-zinc-300 bg-white px-6 py-12 text-center">
      <FileQuestion className="size-8 text-zinc-400" aria-hidden />
      <p className="text-sm text-zinc-700">{file.label ?? file.name} can’t be shown here.</p>
      <a href={file.downloadHref} className="btn-secondary h-8 px-3">
        <Download className="size-4" aria-hidden />
        Download
      </a>
    </div>
  );
}

type ViewProps = {
  file: ViewerFile;
  pins: ViewerPin[];
  activePin: string | null;
  onPick?: (place: PinPlace) => void;
  onSelectPin?: (key: string) => void;
  onReady?: () => void;
};

function PinMarkers({ pins, activePin, onSelectPin }: Pick<ViewProps, "pins" | "activePin" | "onSelectPin">) {
  return (
    <>
      {pins
        .filter((p) => p.x !== null && p.y !== null)
        .map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectPin?.(p.key);
            }}
            aria-label={`Comment ${p.number}: ${p.body || "(no text yet)"}`}
            data-tooltip={p.body || undefined}
            data-pin-key={p.key}
            data-active={activePin === p.key ? "" : undefined}
            aria-pressed={onSelectPin ? activePin === p.key : undefined}
            data-pin-tone={p.tone}
            className={pinClass(activePin === p.key, p.tone)}
            style={{ left: `${(p.x ?? 0) * 100}%`, top: `${(p.y ?? 0) * 100}%` }}
          >
            {p.number}
          </button>
        ))}
    </>
  );
}

function ImageView({ file, pins, activePin, onPick, onSelectPin }: ViewProps) {
  return (
    <div className="flex justify-center">
      <div
        className={`relative inline-block max-w-full ${onPick ? "cursor-crosshair" : ""}`}
        onClick={onPick ? (e) => onPick(placeOf(e)) : undefined}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link to the private bucket; next/image can't optimise it */}
        <img src={file.src} alt={file.label ?? file.name} className="block h-auto max-h-[80vh] w-auto max-w-full select-none" draggable={false} />
        <PinMarkers pins={pins} activePin={activePin} onSelectPin={onSelectPin} />
      </div>
    </div>
  );
}

// pdf.js, loaded on first use (a big library; only PDFs need it).
//
// Batch 47 (note 17): a PDF's first page shows as fast as the network allows.
//   * warmPdf() loads pdf.js and starts ONE worker for the whole tab, ahead of time (the Files page calls it
//     when it goes idle and when the pointer rests on a PDF); every document shares it, so opening the next
//     PDF never waits for a new worker, and none is left behind (each document is destroyed when it leaves
//     the small cache below, never the worker).
//   * With `fastSrc` (a signed link straight to Storage, which answers byte ranges) pdf.js starts on the file
//     as soon as its first bytes arrive and asks for the parts page 1 needs (the end of the file, its index,
//     then page 1's objects) as byte ranges ahead of the rest, which keeps streaming in behind them. How much
//     that saves depends on the file: when its page dictionaries sit together (files with object streams,
//     linearized files) page 1 is a few hundred KB; when every page's dictionary sits next to its contents
//     (Chrome's, Word's, LibreOffice's exports) pdf.js's opening walk to the last page reads most of the file
//     anyway, and it's about as fast as before. Without `fastSrc` (or if that fails) the whole file is
//     fetched first, as before.
//   * Page 1 is drawn first, at the width it's shown (not a fixed 1600 px), and the other pages only once
//     they're near the screen, one at a time, so page 1 never waits behind page 150.
//   * `thumbSrc` (the stored first-page thumbnail) is shown in page 1's place until pdf.js has drawn it.
// Timings go to the browser's performance timeline (alhc:pdf:*) for scripts/perf/pdf-preview-timing.mjs.
type PdfRenderTask = { promise: Promise<void>; cancel: () => void };
type PdfPage = {
  getViewport: (o: { scale: number }) => { width: number; height: number };
  render: (o: { canvasContext: CanvasRenderingContext2D; viewport: { width: number; height: number } }) => PdfRenderTask;
  getOperatorList?: () => Promise<unknown>;
};
type PdfDocument = { numPages: number; getPage: (n: number) => Promise<PdfPage>; getDownloadInfo?: () => Promise<unknown> };
type PdfLib = typeof import("pdfjs-dist");
// `onLink`: the document reads byte ranges with a signed link (`fastSrc`) that expires; `loaded` settles once
// the whole file has arrived (it needs no link any more).
type OpenPdf = { doc: PdfDocument; destroy: () => void; onLink: boolean };

export function pdfWorkerUrl(version: string): string {
  return `/pdfjs/pdf.worker.${version}.min.mjs`;
}

let pdfLib: Promise<{ pdfjs: PdfLib; worker: InstanceType<PdfLib["PDFWorker"]> }> | null = null;

// Loads pdf.js and starts the tab's one worker; cheap to call again (the same promise).
export function warmPdf(): Promise<{ pdfjs: PdfLib; worker: InstanceType<PdfLib["PDFWorker"]> }> {
  if (!pdfLib) {
    pdfLib = import("pdfjs-dist").then((pdfjs) => {
      if (!pdfjs.GlobalWorkerOptions.workerSrc) {
        // Batch 40 (item 7): the static copy of the worker (scripts/copy-pdf-worker.mjs), named by pdf.js's version.
        pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl(pdfjs.version);
      }
      return { pdfjs, worker: new pdfjs.PDFWorker() };
    });
    pdfLib.catch(() => {
      pdfLib = null;
    });
  }
  return pdfLib;
}

// Byte ranges of 256 KB: page 1 of a typical export is one or two of them.
const RANGE_CHUNK_BYTES = 262_144;

// `stream`: a file being shown streams in whole behind its byte ranges (scrolling on finds the pages there);
// a file fetched ahead (prefetch) reads only the ranges its first page needs.
async function openPdf(src: string, fastSrc: string | undefined, stream: boolean): Promise<OpenPdf> {
  const { pdfjs, worker } = await warmPdf();
  if (fastSrc) {
    const task = pdfjs.getDocument({
      url: fastSrc,
      worker,
      isEvalSupported: false,
      // No background filling of every gap with more range requests once the file is open.
      disableAutoFetch: true,
      disableStream: !stream,
      rangeChunkSize: RANGE_CHUNK_BYTES,
    });
    try {
      const doc = (await task.promise) as unknown as PdfDocument;
      return { doc, destroy: () => void task.destroy(), onLink: true };
    } catch {
      void task.destroy();
    }
  }
  const response = await fetch(src);
  if (!response.ok) throw new Error(`PDF ${response.status}`);
  const data = new Uint8Array(await response.arrayBuffer());
  const task = pdfjs.getDocument({ data, worker, isEvalSupported: false });
  const doc = (await task.promise) as unknown as PdfDocument;
  return { doc, destroy: () => void task.destroy(), onLink: false };
}

// Open documents by file: the one on screen plus the last few (← / → back is instant). A document nobody
// shows is kept until KEEP_PDFS newer ones push it out, then destroyed (its pages and canvases go with it).
export const KEEP_PDFS = 3;
// Review fix F22: a document opened on a signed link keeps asking Storage for byte ranges with that link
// (pages scrolled to later; a prefetched one has only read page 1), and the link expires. A media link is
// handed out only while LINK_MARGIN_MS.media (20 minutes) of it are left, so a document is reused for at most
// FAST_LINK_REUSE_MS after it was opened (5 minutes left for the reads that reuse makes); after that it's
// opened again with the caller's fresh link. Once the whole file has arrived it needs no link and is reused
// for as long as it stays in the cache.
export const FAST_LINK_REUSE_MS = LINK_MARGIN_MS.media - 5 * 60_000;
// `reuseUntil`: when it stops being handed out (Infinity: it reads nothing more). `retired`: no longer in the
// map (stale, or a page failed to draw); destroyed once the last view showing it lets go.
type CachedPdf = { promise: Promise<OpenPdf>; users: number; usedAt: number; reuseUntil: number; retired: boolean };
const openDocs = new Map<string, CachedPdf>();
let docClock = 0;

// Pure (for the tests): when a just-opened document stops being reusable.
export function pdfReuseUntil(open: Pick<OpenPdf, "onLink">, openedAt: number): number {
  return open.onLink ? openedAt + FAST_LINK_REUSE_MS : Number.POSITIVE_INFINITY;
}

// Pure (for the tests): whether a cached document may be handed out at `now`. One that is still opening was
// started with a link fresh enough for its opening reads, but only for FAST_LINK_REUSE_MS after that.
export function cachedPdfUsable(entry: Pick<CachedPdf, "reuseUntil" | "retired">, now: number): boolean {
  return !entry.retired && now < entry.reuseUntil;
}

// Takes a document out of the cache (the next acquire opens it again); it's destroyed now when nobody shows
// it, else when the last view lets go.
function retirePdf(key: string, entry: CachedPdf) {
  if (openDocs.get(key) === entry) openDocs.delete(key);
  if (entry.retired) return;
  entry.retired = true;
  if (entry.users <= 0) entry.promise.then((open) => open.destroy()).catch(() => undefined);
}

// Which documents to close (pure, for the tests): only ones nobody shows, oldest use first, past `keep`.
export function idlePdfsToClose(entries: { key: string; users: number; usedAt: number }[], keep = KEEP_PDFS): string[] {
  const idle = entries.filter((e) => e.users <= 0).sort((a, b) => a.usedAt - b.usedAt);
  return idle.slice(0, Math.max(0, idle.length - keep)).map((e) => e.key);
}

function trimPdfs() {
  const close = idlePdfsToClose([...openDocs.entries()].map(([key, e]) => ({ key, users: e.users, usedAt: e.usedAt })));
  for (const key of close) {
    const entry = openDocs.get(key);
    openDocs.delete(key);
    entry?.promise.then((open) => open.destroy()).catch(() => undefined);
  }
}

function acquirePdf(
  key: string,
  src: string,
  fastSrc: string | undefined,
  stream = true,
): { promise: Promise<OpenPdf>; release: () => void; retire: () => void } {
  let entry = openDocs.get(key);
  if (entry && !cachedPdfUsable(entry, Date.now())) {
    retirePdf(key, entry);
    entry = undefined;
  }
  if (!entry) {
    const openedAt = Date.now();
    const opened: CachedPdf = {
      promise: openPdf(src, fastSrc, stream),
      users: 0,
      usedAt: 0,
      // Until it has opened: a fresh link is good for at least this long.
      reuseUntil: openedAt + FAST_LINK_REUSE_MS,
      retired: false,
    };
    entry = opened;
    openDocs.set(key, opened);
    opened.promise.then(
      (open) => {
        opened.reuseUntil = pdfReuseUntil(open, openedAt);
        // The whole file arrived (a file being shown streams in): no link needed any more.
        if (open.onLink) {
          open.doc
            .getDownloadInfo?.()
            .then(() => {
              opened.reuseUntil = Number.POSITIVE_INFINITY;
            })
            .catch(() => undefined);
        }
      },
      // A failed open isn't kept: the next try starts over.
      () => {
        if (openDocs.get(key) === opened) openDocs.delete(key);
      },
    );
  }
  const held = entry;
  held.users += 1;
  held.usedAt = ++docClock;
  let released = false;
  return {
    promise: held.promise,
    retire: () => retirePdf(key, held),
    release: () => {
      if (released) return;
      released = true;
      held.users -= 1;
      held.usedAt = ++docClock;
      if (held.retired && held.users <= 0) held.promise.then((open) => open.destroy()).catch(() => undefined);
      trimPdfs();
    },
  };
}

const pdfKey = (file: Pick<ViewerFile, "id" | "src">) => `${file.id}|${file.src}`;

// Opens a PDF ahead of time and reads its first page (the overlay's next / previous file), so showing it
// later only draws. Stays in the cache like a document that was shown.
export function prefetchPdf(file: Pick<ViewerFile, "id" | "src" | "fastSrc">): Promise<void> {
  const { promise, release } = acquirePdf(pdfKey(file), file.src, file.fastSrc, false);
  return promise
    .then(async ({ doc }) => {
      const page = await doc.getPage(1);
      await page.getOperatorList?.();
    })
    .catch(() => undefined)
    .finally(release);
}

function mark(name: string) {
  try {
    performance.mark(name);
  } catch {
    // The timeline is optional.
  }
}

function measure(name: string, start: string, end: string) {
  try {
    performance.measure(name, start, end);
  } catch {
    // A missing mark (the PDF was closed first) just means no measurement.
  }
}

// Draws pages one at a time per document (page 1 first: it asks first).
const renderQueues = new WeakMap<PdfDocument, Promise<void>>();
function queueRender(doc: PdfDocument, work: () => Promise<void>): Promise<void> {
  const next = (renderQueues.get(doc) ?? Promise.resolve()).then(work, work);
  renderQueues.set(
    doc,
    next.catch(() => undefined),
  );
  return next;
}

// Review fix F23: redraw a drawn page once its box is this much wider than it was drawn for (pure, for the
// tests). Shrinking keeps the sharper bitmap.
export const PDF_REDRAW_GROWTH = 1.15;
export const PDF_REDRAW_DEBOUNCE_MS = 200;
export function pdfNeedsRedraw(drawnWidth: number, shownWidth: number): boolean {
  return drawnWidth > 0 && shownWidth > drawnWidth * PDF_REDRAW_GROWTH;
}

export function isRenderCancelled(error: unknown): boolean {
  return !!error && typeof error === "object" && (error as { name?: unknown }).name === "RenderingCancelledException";
}

function PdfView({ file, pins, activePin, onPick, onSelectPin, onReady }: ViewProps) {
  const [doc, setDoc] = useState<PdfDocument | null>(null);
  const [failed, setFailed] = useState(false);
  const [firstRatio, setFirstRatio] = useState<number | null>(null);
  const [thumbBroken, setThumbBroken] = useState(false);
  // Review fix F22: a page that fails to draw (its byte ranges refused: the signed link expired while the PDF
  // stayed open) reopens the document from the whole file (`src`, a fresh link each time) once.
  const [wholeFileKey, setWholeFileKey] = useState<string | null>(null);
  const retireRef = useRef<(() => void) | null>(null);
  const readyRef = useRef(onReady);
  useEffect(() => {
    readyRef.current = onReady;
  });
  const key = pdfKey(file);
  const wholeFile = wholeFileKey === key;
  const fastSrc = wholeFile ? undefined : file.fastSrc;
  const thumbSrc = !thumbBroken ? file.thumbSrc : undefined;
  useEffect(() => {
    let live = true;
    const opened = `alhc:pdf:open:${file.id}`;
    mark(opened);
    const { promise, release, retire } = acquirePdf(key, file.src, fastSrc);
    retireRef.current = retire;
    promise
      .then(async ({ doc: loaded }) => {
        if (!live) return;
        mark(`alhc:pdf:doc:${file.id}`);
        // Page 1's shape is every page's until each is measured (no jump as they draw).
        const first = await loaded.getPage(1);
        const base = first.getViewport({ scale: 1 });
        if (!live) return;
        setFirstRatio(base.height / base.width);
        setDoc(loaded);
      })
      .catch(() => {
        if (!live) return;
        setFailed(true);
        // The Download card is what's shown: the Files preview moves on to fetching the neighbours.
        readyRef.current?.();
      });
    return () => {
      live = false;
      release();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the document is the file (key); a newer link to the same file doesn't reopen it (an expired one does: acquirePdf, and wholeFile)
  }, [key, wholeFile]);
  const pageFailed = () => {
    if (wholeFile) return;
    retireRef.current?.();
    setDoc(null);
    setWholeFileKey(key);
  };
  if (failed) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-zinc-300 bg-white px-6 py-12 text-center">
        <p className="text-sm text-zinc-700">This PDF couldn’t be shown here.</p>
        <a href={file.downloadHref} className="btn-secondary h-8 px-3">
          <Download className="size-4" aria-hidden />
          Download
        </a>
      </div>
    );
  }
  if (!doc) {
    if (!thumbSrc) {
      return (
        <p role="status" className="py-12 text-center text-sm text-zinc-500">
          Loading the PDF…
        </p>
      );
    }
    return (
      <div className="flex flex-col items-center gap-4">
        <div className="w-full max-w-3xl">
          <p className="mb-1 text-xs text-zinc-500">Page 1</p>
          <div className="relative w-full border border-zinc-200 bg-white shadow-sm">
            <PdfThumb src={thumbSrc} fileId={file.id} onBroken={() => setThumbBroken(true)} />
          </div>
        </div>
        <p role="status" className="text-xs text-zinc-500">
          Loading the full PDF…
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-4">
      {Array.from({ length: Math.min(doc.numPages, 200) }, (_, i) => i + 1).map((page) => (
        <PdfPageView
          key={page}
          doc={doc}
          page={page}
          fileId={file.id}
          defaultRatio={firstRatio}
          placeholderSrc={page === 1 ? thumbSrc : undefined}
          onDrawn={page === 1 ? onReady : undefined}
          onFailed={pageFailed}
          pins={pins.filter((p) => (p.page ?? 1) === page)}
          activePin={activePin}
          onPick={onPick ? (place) => onPick({ ...place, page }) : undefined}
          onSelectPin={onSelectPin}
        />
      ))}
      {doc.numPages > 200 ? <p className="text-xs text-zinc-500">Only the first 200 pages are shown.</p> : null}
    </div>
  );
}

function PdfThumb({ src, fileId, onBroken, cover }: { src: string; fileId: string; onBroken: () => void; cover?: boolean }) {
  const [loaded, setLoaded] = useState(false);
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a signed link to the private bucket; next/image can't optimise it
    <img
      src={src}
      alt=""
      aria-hidden
      data-pdf-thumb=""
      data-pdf-thumb-loaded={loaded ? "" : undefined}
      onLoad={() => {
        setLoaded(true);
        mark(`alhc:pdf:thumb:${fileId}`);
        measure("alhc:pdf:placeholder", `alhc:pdf:open:${fileId}`, `alhc:pdf:thumb:${fileId}`);
      }}
      onError={onBroken}
      draggable={false}
      className={cover ? "absolute inset-0 block h-full w-full select-none object-contain" : "block h-auto w-full select-none"}
    />
  );
}

// The closest element that scrolls (the overlay's PDF box, the review page's file pane), else the window.
function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

function PdfPageView({
  doc,
  page,
  fileId,
  defaultRatio,
  placeholderSrc,
  onDrawn,
  onFailed,
  pins,
  activePin,
  onPick,
  onSelectPin,
}: {
  doc: PdfDocument;
  page: number;
  fileId: string;
  defaultRatio: number | null;
  placeholderSrc?: string;
  onDrawn?: () => void;
  onFailed?: () => void;
  pins: ViewerPin[];
  activePin: string | null;
  onPick?: (place: PinPlace) => void;
  onSelectPin?: (key: string) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [ratio, setRatio] = useState<number | null>(null);
  // Page 1 draws at once; the others when they come within a screen or so of view.
  const [near, setNear] = useState(page === 1);
  const [drawn, setDrawn] = useState(false);
  // Review fix F23: the CSS width the canvas was drawn for; when the box grows well past it (side pane → full
  // screen, Expand) the page is drawn again, so text never reads as a stretched, blurry bitmap.
  const drawnWidthRef = useRef(0);
  const [redraws, setRedraws] = useState(0);
  const [thumbBroken, setThumbBroken] = useState(false);
  const drawnRef = useRef(onDrawn);
  const failedRef = useRef(onFailed);
  useEffect(() => {
    drawnRef.current = onDrawn;
    failedRef.current = onFailed;
  });
  useEffect(() => {
    if (near) return;
    const box = boxRef.current;
    if (!box || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { root: scrollParent(box), rootMargin: "800px 0px" },
    );
    observer.observe(box);
    return () => observer.disconnect();
  }, [near]);
  useEffect(() => {
    if (!drawn) return;
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (pdfNeedsRedraw(drawnWidthRef.current, box.clientWidth)) setRedraws((n) => n + 1);
      }, PDF_REDRAW_DEBOUNCE_MS);
    });
    observer.observe(box);
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [drawn]);
  useEffect(() => {
    if (!near) return;
    let live = true;
    let task: PdfRenderTask | null = null;
    void queueRender(doc, async () => {
      if (!live) return;
      const p = await doc.getPage(page);
      const base = p.getViewport({ scale: 1 });
      const canvas = canvasRef.current;
      if (!canvas || !live) return;
      // As wide as it's shown, in device pixels (sharp on retina), at most 2.5× the page's own size.
      const shownWidth = boxRef.current?.clientWidth || 0;
      const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
      const scale = shownWidth > 0 ? Math.min(2.5, Math.max(0.5, (shownWidth * dpr) / base.width)) : Math.min(2.5, Math.max(1, 1600 / base.width));
      const viewport = p.getViewport({ scale });
      // A redraw is drawn off screen and copied in when done, so the page never flashes blank meanwhile.
      const redraw = drawnWidthRef.current > 0;
      const target = redraw ? document.createElement("canvas") : canvas;
      target.width = Math.floor(viewport.width);
      target.height = Math.floor(viewport.height);
      setRatio(viewport.height / viewport.width);
      const context = target.getContext("2d");
      if (!context) return;
      task = p.render({ canvasContext: context, viewport });
      await task.promise;
      if (!live) return;
      if (target !== canvas) {
        canvas.width = target.width;
        canvas.height = target.height;
        canvas.getContext("2d")?.drawImage(target, 0, 0);
      }
      drawnWidthRef.current = shownWidth || 1;
      setDrawn(true);
      drawnRef.current?.();
      if (page === 1) {
        mark(`alhc:pdf:page1:${fileId}`);
        measure("alhc:pdf:first-page", `alhc:pdf:open:${fileId}`, `alhc:pdf:page1:${fileId}`);
      }
    }).catch((error: unknown) => {
      // A draw cancelled because the page went away isn't a failure; anything else (a refused byte range) is.
      if (live && !isRenderCancelled(error)) failedRef.current?.();
    });
    return () => {
      live = false;
      task?.cancel();
    };
  }, [doc, page, near, fileId, redraws]);
  const shownRatio = ratio ?? defaultRatio;
  return (
    <div className="w-full max-w-3xl" data-pdf-page={page} data-pdf-ready={page === 1 && drawn ? "1" : undefined}>
      <p className="mb-1 text-xs text-zinc-500">Page {page}</p>
      <div
        ref={boxRef}
        className={`relative w-full border border-zinc-200 bg-white shadow-sm ${onPick ? "cursor-crosshair" : ""}`}
        style={shownRatio ? { aspectRatio: `1 / ${shownRatio}` } : { minHeight: "12rem" }}
        onClick={onPick ? (e) => onPick(placeOf(e)) : undefined}
      >
        <canvas ref={canvasRef} aria-label={`Page ${page}`} className="block h-full w-full" />
        {placeholderSrc && !drawn && !thumbBroken ? (
          <PdfThumb src={placeholderSrc} fileId={fileId} cover onBroken={() => setThumbBroken(true)} />
        ) : null}
        <PinMarkers pins={pins} activePin={activePin} onSelectPin={onSelectPin} />
      </div>
    </div>
  );
}

function VideoView({ file, pins, activePin, onPick, onSelectPin }: ViewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState(0);
  const [now, setNow] = useState(0);
  const timed = pins.filter((p) => p.time !== null);
  const ticks = timeScaleTicks(duration);
  // Picking a pin (here or in the list) jumps the player to it.
  useEffect(() => {
    const pin = timed.find((p) => p.key === activePin);
    const video = videoRef.current;
    if (pin && pin.time !== null && video) {
      video.currentTime = pin.time;
      video.pause();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the chosen pin changes
  }, [activePin]);
  return (
    <div className="flex flex-col gap-2">
      <video
        ref={videoRef}
        src={file.src}
        controls
        preload="metadata"
        playsInline
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
        onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)}
        className="max-h-[70vh] w-full rounded-lg bg-black"
      >
        <a href={file.downloadHref}>Download {file.label ?? file.name}</a>
      </video>
      <div className="flex flex-wrap items-center gap-3">
        {/* Oct 27 notes (batch 5): a timeline under the player — light time-scale ticks, a tick and a
            numbered marker per comment at its moment (click to jump there), and the playhead. Clicking the
            track itself seeks too. */}
        <div className="min-w-40 flex-1">
          <div
            className="relative h-8 cursor-pointer rounded bg-zinc-100"
            role="group"
            aria-label={`Comments on the timeline${duration > 0 ? ` (${timed.length})` : ""}`}
            onClick={(e) => {
              const video = videoRef.current;
              if (!video || duration <= 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              video.currentTime = Math.min(duration, Math.max(0, ((e.clientX - rect.left) / rect.width) * duration));
            }}
          >
            {duration > 0
              ? ticks.map((t) => (
                  <span
                    key={`tick-${t}`}
                    aria-hidden
                    className="absolute bottom-0 h-1.5 w-px bg-zinc-300"
                    style={{ left: `${(t / duration) * 100}%` }}
                  />
                ))
              : null}
            {duration > 0
              ? timed.map((p) => (
                  <span
                    key={`line-${p.key}`}
                    aria-hidden
                    className={`absolute top-0 h-full w-0.5 -translate-x-1/2 ${activePin === p.key ? "bg-amber-400" : "bg-accent-300"}`}
                    style={{ left: `${Math.min(100, ((p.time ?? 0) / duration) * 100)}%` }}
                  />
                ))
              : null}
            {duration > 0
              ? timed.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectPin?.(p.key);
                    }}
                    aria-label={`Comment ${p.number} at ${timeLabel(p.time ?? 0)}: ${p.body || "(no text yet)"}`}
                    data-pin-key={p.key}
                    data-active={activePin === p.key ? "" : undefined}
                    aria-pressed={onSelectPin ? activePin === p.key : undefined}
                    data-pin-tone={p.tone}
                    data-tooltip={`${timeLabel(p.time ?? 0)} · ${p.body}`}
                    className={`${pinClass(activePin === p.key, p.tone)} top-1/2 size-5 text-2xs`}
                    style={{ left: `${Math.min(100, ((p.time ?? 0) / duration) * 100)}%` }}
                  >
                    {p.number}
                  </button>
                ))
              : null}
            {duration > 0 ? (
              <span aria-hidden className="absolute top-0 h-full w-px bg-zinc-500" style={{ left: `${Math.min(100, (now / duration) * 100)}%` }} />
            ) : null}
          </div>
          {duration > 0 ? (
            <div aria-hidden className="relative mt-0.5 h-4 text-2xs tabular-nums text-zinc-400">
              <span className="absolute left-0">0:00</span>
              {ticks.map((t) => (
                <span key={`label-${t}`} className="absolute -translate-x-1/2" style={{ left: `${(t / duration) * 100}%` }}>
                  {timeLabel(t)}
                </span>
              ))}
            </div>
          ) : null}
        </div>
        {onPick ? (
          <button
            type="button"
            onClick={() => {
              const video = videoRef.current;
              video?.pause();
              onPick({ time: Math.round((video?.currentTime ?? 0) * 10) / 10 });
            }}
            className="btn-secondary h-8 px-3"
          >
            <MessageSquarePlus className="size-4" aria-hidden />
            Comment at {timeLabel(now)}
          </button>
        ) : null}
      </div>
    </div>
  );
}
