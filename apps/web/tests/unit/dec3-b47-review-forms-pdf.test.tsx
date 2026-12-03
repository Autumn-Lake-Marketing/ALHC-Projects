// Batch 47 review fixes F22–F24 and two screenshot problems (create-forms-pdf):
//   F22: a cached pdf.js document opened on a signed link isn't reused once that link may have expired, and a
//        page that fails to draw reopens the document from the whole file.
//   F23: a drawn PDF page is drawn again when its box grows well past the width it was drawn for.
//   F24: a saved task an automation moved to another section isn't reported as hidden by the view's filters.
//   Screenshots: three paths side by side fit the preview (it widens; more scroll with visible buttons), and
//   the form editor's header keeps its title readable at 390 px.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, mock, test } from "node:test";
import { LINK_MARGIN_MS } from "@alhc/core/query/attachment-links";
import { previewWidth, widestFork, type ForkItem } from "@alhc/core/form-fork";
import {
  cachedPdfUsable,
  FAST_LINK_REUSE_MS,
  isRenderCancelled,
  PDF_REDRAW_GROWTH,
  pdfNeedsRedraw,
  pdfReuseUntil,
} from "@/components/review/review-viewer";
import { stripOverflow } from "@/components/forms/flow-fork";
import { PREVIEW_MAX_WIDTH } from "@/components/forms/form-editor";
import {
  addPendingCreate,
  notePendingScope,
  onPendingHidden,
  pendingShownElsewhere,
  registerPendingAsker,
  resetPendingCreatesForTests,
  type PendingCreate,
} from "@/lib/pending-creates";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const viewer = read("../../src/components/review/review-viewer.tsx");
const shared = read("../../src/components/project/shared.tsx");
const editor = read("../../src/components/forms/form-editor.tsx");
const fork = read("../../src/components/forms/flow-fork.tsx");

afterEach(() => {
  resetPendingCreatesForTests();
  mock.timers.reset();
});

// ---- F22 ----------------------------------------------------------------------------------------------

test("F22: a document opened on a signed link is reused only while that link is surely still good", () => {
  // Links are handed out with at least LINK_MARGIN_MS.media left: reuse ends well inside that.
  assert.ok(FAST_LINK_REUSE_MS > 0 && FAST_LINK_REUSE_MS < LINK_MARGIN_MS.media);
  const openedAt = 1_000_000;
  const until = pdfReuseUntil({ onLink: true }, openedAt);
  assert.equal(until, openedAt + FAST_LINK_REUSE_MS);
  assert.equal(cachedPdfUsable({ reuseUntil: until, retired: false }, openedAt + 60_000), true, "a minute later: reused");
  // The scenario: B prefetched, the person comes back 30 minutes later — it's opened again, not reused.
  assert.equal(cachedPdfUsable({ reuseUntil: until, retired: false }, openedAt + 30 * 60_000), false);
  // A document read from the whole file (or fully arrived) needs no link: reused as long as it's cached.
  assert.equal(pdfReuseUntil({ onLink: false }, openedAt), Number.POSITIVE_INFINITY);
  assert.equal(cachedPdfUsable({ reuseUntil: Number.POSITIVE_INFINITY, retired: false }, openedAt + 86_400_000), true);
  assert.equal(cachedPdfUsable({ reuseUntil: Number.POSITIVE_INFINITY, retired: true }, openedAt), false, "a retired one never");
});

test("F22: stale documents are reopened, fully loaded ones stop needing their link, failed pages reopen from the whole file", () => {
  assert.match(viewer, /if \(entry && !cachedPdfUsable\(entry, Date\.now\(\)\)\) \{\s*retirePdf\(key, entry\);/);
  assert.match(viewer, /getDownloadInfo\?\.\(\)/, "the whole file arrived: reuseUntil = Infinity");
  assert.match(viewer, /onFailed=\{pageFailed\}/);
  assert.match(viewer, /setWholeFileKey\(key\)/);
  assert.match(viewer, /const fastSrc = wholeFile \? undefined : file\.fastSrc;/, "the reopen reads `src`, a fresh link");
  assert.match(viewer, /if \(live && !isRenderCancelled\(error\)\) failedRef\.current\?\.\(\)/);
  // A retired document held by a view is destroyed when that view lets go (never leaked, never pulled away).
  assert.match(viewer, /if \(held\.retired && held\.users <= 0\) held\.promise\.then\(\(open\) => open\.destroy\(\)\)/);
  assert.equal(isRenderCancelled({ name: "RenderingCancelledException" }), true);
  assert.equal(isRenderCancelled(new Error("Bad Request")), false);
  assert.equal(isRenderCancelled(null), false);
});

// ---- F23 ----------------------------------------------------------------------------------------------

test("F23: a page is drawn again when its box grows noticeably (side pane → full screen), not on small changes or shrinking", () => {
  assert.equal(pdfNeedsRedraw(380, 900), true);
  assert.equal(pdfNeedsRedraw(380, 380 * PDF_REDRAW_GROWTH - 1), false, "a small change keeps the drawing");
  assert.equal(pdfNeedsRedraw(900, 380), false, "shrinking keeps the sharper bitmap");
  assert.equal(pdfNeedsRedraw(0, 900), false, "not drawn yet");
  assert.match(viewer, /new ResizeObserver\(/);
  assert.match(viewer, /if \(pdfNeedsRedraw\(drawnWidthRef\.current, box\.clientWidth\)\) setRedraws/);
  assert.match(viewer, /\[doc, page, near, fileId, redraws\]/);
  assert.match(viewer, /drawImage\(target, 0, 0\)/, "a redraw is copied in when done (no blank flash)");
});

// ---- F24 ----------------------------------------------------------------------------------------------

test("F24: a saved task that shows up in another section is dropped quietly, not reported as filtered out", () => {
  const SCOPE = "tasks:p:inbox";
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  resetPendingCreatesForTests();
  let ask = () => undefined as void;
  registerPendingAsker(SCOPE, () => ask());
  const hidden: PendingCreate[] = [];
  onPendingHidden(SCOPE, (entry) => hidden.push(entry));
  notePendingScope(SCOPE, [], { copy: 0 });
  const handle = addPendingCreate(SCOPE, "New flyer", { atTop: false }, []);
  handle.settle({ savedId: "t9" });
  // The automation moved it to Triage: every copy of Inbox lacks it, but the page has it.
  let n = 0;
  ask = () => notePendingScope(SCOPE, [], { copy: ++n });
  mock.timers.tick(60_000);
  assert.equal(hidden.length, 1, "the row is dropped from Inbox");
  const page = [
    { id: "t1", title: "Old" },
    { id: "t9", title: "New flyer", sectionId: "triage" },
  ];
  assert.equal(pendingShownElsewhere(hidden[0], page), true, "…and it's on the page in Triage: no toast");
  assert.equal(pendingShownElsewhere(hidden[0], [{ id: "t1", title: "Old" }]), false, "really hidden: the toast says so");
  assert.equal(pendingShownElsewhere({ savedId: null }, page), false);
  assert.equal(pendingShownElsewhere(hidden[0], undefined), false);
  // The List / Board rows check it before the "filters hide it" toast.
  assert.ok(shared.indexOf("pendingShownElsewhere(entry, serverCopy)") < shared.indexOf("This view’s filters hide it"));
});

// ---- screenshots --------------------------------------------------------------------------------------

const forkOf = (columns: number): ForkItem =>
  ({ kind: "fork", columns: Array.from({ length: columns }, (_, i) => ({ key: `c${i}` })) }) as unknown as ForkItem;
const question = { kind: "question" } as unknown as ForkItem;

test("form preview: three paths side by side get a wider card; more columns scroll with visible buttons", () => {
  assert.equal(widestFork([question]), 0);
  assert.equal(widestFork([forkOf(2), question, forkOf(3)]), 3);
  assert.equal(previewWidth([question]), "form");
  assert.equal(previewWidth([forkOf(2)]), "fork");
  assert.equal(previewWidth([forkOf(3)]), "wide-fork");
  // 3 × 15rem + 2 × 0.75rem gaps + 2 × 1.5rem padding = 49.5rem: max-w-5xl (64rem) holds it, max-w-3xl (48rem) didn't.
  assert.equal(PREVIEW_MAX_WIDTH["wide-fork"], "max-w-5xl");
  assert.equal(PREVIEW_MAX_WIDTH.fork, "max-w-3xl");
  assert.match(editor, /PREVIEW_MAX_WIDTH\[width\]/);
  assert.deepEqual(stripOverflow(0, 700, 1000), { left: false, right: true });
  assert.deepEqual(stripOverflow(300, 700, 1000), { left: true, right: false });
  assert.deepEqual(stripOverflow(0, 700, 700), { left: false, right: false });
  assert.match(fork, /aria-label="Show the paths to the right"/);
  assert.match(fork, /aria-label="Show the paths to the left"/);
});

test("form editor header at 390 px: the title block keeps its width, so the buttons wrap below it", () => {
  assert.match(editor, /min-w-\[min\(14rem,calc\(100%_-_2\.5rem\)\)\] flex-1 max-sm:min-w-\[calc\(100%_-_2\.5rem\)\]" data-form-editor-title=""/);
  assert.match(editor, /<header className="flex min-h-14 shrink-0 flex-wrap/);
});
