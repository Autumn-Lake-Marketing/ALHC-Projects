// Batch 47 (note 17): the Files tab's PDF preview — what gets fetched ahead, which open documents are
// closed, the JSON form of /attachments/<id>, the worker's long cache, and the pieces the overlay and the
// viewer must keep (one shared worker, page 1 first, the thumbnail in its place, no <iframe>).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DEEP_PREFETCH_MAX_BYTES, previewPrefetchPlan } from "@/components/file-preview-overlay";
import { idlePdfsToClose, KEEP_PDFS, pdfWorkerUrl, ReviewViewer } from "@/components/review/review-viewer";
import { securityHeaderRules, type HeaderRule } from "../../security-headers";
import { PDF_WORKER_CACHE_RULE } from "../../static-cache-headers";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const overlay = read("../../src/components/file-preview-overlay.tsx");
const viewer = read("../../src/components/review/review-viewer.tsx");
const route = read("../../src/app/attachments/[id]/route.ts");
const files = read("../../src/components/project/project-files.tsx");
const config = read("../../next.config.ts");

test("what a file gets ahead of opening: pdf.js + thumbnail + page 1 for a PDF (not for a big one), the image itself, nothing else", () => {
  assert.deepEqual(previewPrefetchPlan({ fileName: "deck.pdf", contentType: "application/pdf", sizeBytes: 2_000_000 }), {
    pdfjs: true,
    images: ["thumb"],
    firstPage: true,
  });
  const big = previewPrefetchPlan({ fileName: "scan.pdf", contentType: "application/pdf", sizeBytes: DEEP_PREFETCH_MAX_BYTES + 1 });
  assert.equal(big.firstPage, false, "a big PDF gets only its links and thumbnail");
  assert.equal(big.pdfjs, true);
  assert.equal(previewPrefetchPlan({ fileName: "deck.pdf", contentType: "application/pdf", sizeBytes: 1000 }, false).firstPage, false, "shallow");
  assert.deepEqual(previewPrefetchPlan({ fileName: "photo.png", contentType: "image/png", sizeBytes: 10 }), {
    pdfjs: false,
    images: ["preview"],
    firstPage: false,
  });
  assert.deepEqual(previewPrefetchPlan({ fileName: "notes.docx", contentType: null, sizeBytes: 10 }), { pdfjs: false, images: [], firstPage: false });
});

test("open PDFs: only ones nobody shows are closed, oldest first, keeping the last few", () => {
  assert.equal(KEEP_PDFS, 3);
  const entries = [
    { key: "a", users: 0, usedAt: 1 },
    { key: "b", users: 1, usedAt: 2 },
    { key: "c", users: 0, usedAt: 3 },
    { key: "d", users: 0, usedAt: 4 },
    { key: "e", users: 0, usedAt: 5 },
    { key: "f", users: 0, usedAt: 6 },
  ];
  assert.deepEqual(idlePdfsToClose(entries), ["a", "c"]);
  assert.deepEqual(idlePdfsToClose(entries, 0), ["a", "c", "d", "e", "f"]);
  assert.deepEqual(idlePdfsToClose(entries.slice(0, 3)), [], "under the limit: nothing closes");
});

test("the viewer: one worker for the tab, shared by every document, page 1 first, documents destroyed", () => {
  assert.equal(pdfWorkerUrl("4.10.38"), "/pdfjs/pdf.worker.4.10.38.min.mjs");
  assert.equal(viewer.match(/new pdfjs\.PDFWorker\(/g)?.length, 1, "one PDFWorker");
  assert.match(viewer, /getDocument\(\{\s*url: fastSrc,\s*worker,/);
  assert.match(viewer, /getDocument\(\{ data, worker,/);
  assert.match(viewer, /IntersectionObserver/);
  assert.match(viewer, /useState\(page === 1\)/, "page 1 draws at once, the rest when near");
  assert.match(viewer, /task\.destroy\(\)/);
  assert.doesNotMatch(viewer, /import\.meta\.url/);
  assert.match(viewer, /export function warmPdf\(/);
});

test("the viewer shows the stored thumbnail while the PDF opens, and 'Loading the PDF…' without one", () => {
  const file = { id: "f1", name: "deck.pdf", contentType: "application/pdf", src: "/attachments/f1?media=1", downloadHref: "/attachments/f1?download" };
  const withThumb = renderToStaticMarkup(<ReviewViewer file={{ ...file, thumbSrc: "https://storage.example/thumb.jpg" }} pins={[]} activePin={null} />);
  assert.match(withThumb, /data-pdf-thumb=""/);
  assert.match(withThumb, /src="https:\/\/storage\.example\/thumb\.jpg"/);
  assert.match(withThumb, /Loading the full PDF/);
  const without = renderToStaticMarkup(<ReviewViewer file={file} pins={[]} activePin={null} />);
  assert.doesNotMatch(without, /data-pdf-thumb/);
  assert.match(without, /Loading the PDF…/);
});

test("the overlay opens a PDF on its cached signed link with the thumbnail, fetches the neighbours ahead, and never frames it", () => {
  assert.match(overlay, /fastSrc: media\?\.url, thumbSrc: thumb\?\.url/);
  assert.match(overlay, /getAttachmentLink\(/);
  assert.match(overlay, /useEffect\(\(\) => warmPdfViewer\(\), \[\]\)/, "pdf.js loads beside the link requests, not after them");
  assert.match(overlay, /warmFilePreview\(f\)/, "next / previous files are got ready");
  assert.match(overlay, /requestPreviewThumbnail\(file\.taskId, file\.id\)/);
  assert.doesNotMatch(overlay, /<iframe/);
  // The Files page warms pdf.js while idle and a file when the pointer rests on it (or it's focused).
  assert.match(files, /requestIdleCallback\(warmPdfViewer/);
  assert.match(files, /onPointerEnter=\{\(\) => warmSoon\(file\)\}/);
  assert.match(files, /onFocus=\{\(\) => warmSoon\(file\)\}/);
});

test("/attachments/<id>?json=1 answers the signed link as JSON (expiry + seconds left), never cached, the row read beside the viewer check", () => {
  assert.match(route, /Promise\.all\(\[getViewer\(api\), getAttachmentFile\(api, id\)\]\)/);
  assert.match(route, /searchParams\.get\("json"\) === "1"/);
  assert.match(route, /NextResponse\.json\(linkFor\(/);
  assert.match(route, /expiresIn:/);
  assert.match(route, /"private, no-store"/);
  // A missing file (or thumbnail) is a 404 in JSON too, so the cache can say "none".
  assert.match(route, /missing\(json, "No thumbnail", 404\)/);
});

const require = createRequire(import.meta.url);
const { buildCustomRoute } = require("next/dist/lib/build-custom-route.js") as {
  buildCustomRoute: (type: "header", route: HeaderRule) => { regex: string };
};
function headersFor(pathname: string, rules: HeaderRule[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const rule of rules) {
    const { regex } = buildCustomRoute("header", rule);
    if (new RegExp(regex, "i").test(pathname)) for (const h of rule.headers) out.set(h.key.toLowerCase(), h.value);
  }
  return out;
}

test("the versioned pdf.js worker is cached for good, and keeps every security header", () => {
  assert.match(config, /PDF_WORKER_CACHE_RULE/);
  const rules = [...securityHeaderRules({ supabaseUrl: "https://abcdefghijklmnop.supabase.co", dev: false }), PDF_WORKER_CACHE_RULE];
  const worker = headersFor("/pdfjs/pdf.worker.4.10.38.min.mjs", rules);
  assert.equal(worker.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(worker.get("x-content-type-options"), "nosniff");
  assert.ok(worker.get("strict-transport-security"));
  assert.equal(headersFor("/attachments/abc", rules).get("cache-control"), undefined, "nothing else gets it");
  assert.equal(headersFor("/projects/p/files", rules).get("cache-control"), undefined);
});
