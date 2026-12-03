// Batch 47 (note 17): how long the Files tab's preview takes to show a PDF's first page, before and after.
//
// What it runs: the real FilePreviewOverlay + ReviewViewer components (React, pdf.js, the app's own
// Tailwind CSS), bundled twice — from a git ref ("before", default the commit this batch started from) and
// from the working tree ("after") — in headless Chrome, against a local stand-in for the two servers a
// preview talks to:
//   * the app (this script's server): the harness page, the pdf.js worker at /pdfjs/…, and
//     /attachments/<id> — a redirect to a fresh signed link (as the real route answers), or with ?json=1 the
//     link as JSON. Before answering it waits `--server-rtt` ms per Supabase call the real route makes in a
//     row (before: viewer check, then the row, then Storage's info, then signing = 4; after: viewer check and
//     row together, info, signing = 3; a PDF's thumbnail link = 2). That is a model of the route, not the
//     route: the real one needs Supabase Auth, PostgREST, and Storage.
//   * Storage (another origin): the files, byte ranges (206), CORS with the range headers exposed (turn that
//     off with --no-expose to see the fallback), Cache-Control max-age=3600 (what supabase-js uploads set),
//     and every signed link's token different, like Storage's.
// Chrome's network is throttled with the DevTools protocol (--latency ms per request, --mbps down/up).
//
// The PDFs are made here: page-sized JPEG scans with a little text (1 page / 30 pages / 150 pages), and a
// 1200-px first-page thumbnail for each (what the server draws and stores next to the file).
//
// Measured in the page, from the moment the overlay is asked to open (the click's handler) to:
//   placeholder  the first-page thumbnail is painted (after only)
//   page1        page 1's canvas has pixels drawn by pdf.js
// plus the bytes Storage sent before page 1 and how many pdf.js Workers exist after moving through files.
//
// Usage (from the repo root):
//   PLAYWRIGHT_CORE=/path/to/playwright-core node scripts/perf/pdf-preview-timing.mjs [--rounds 3]
//     [--before-ref cb2afc2] [--latency 40] [--mbps 50] [--server-rtt 40] [--no-expose] [--only before|after] [--no-moves]
// Prints JSON (medians and every sample). Needs Chrome (CHROME, default /usr/bin/google-chrome) and the
// repo's node_modules (rolldown comes with vite; @tailwindcss/postcss, pdfjs-dist, @napi-rs/canvas).
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const load = createRequire(path.join(ROOT, "package.json"));
const { chromium } = load(process.env.PLAYWRIGHT_CORE ?? "playwright-core");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith("--") ? true : v;
}
const ROUNDS = Number(arg("rounds", 3));
const BEFORE_REF = arg("before-ref", "cb2afc2");
const LATENCY = Number(arg("latency", 40));
const MBPS = Number(arg("mbps", 50));
const SERVER_RTT = Number(arg("server-rtt", 40));
const EXPOSE = !arg("no-expose", false);
const ONLY = arg("only", null);
// --no-moves skips the → / ← / reopen / worker-count part (the before code keeps every PDF it opened, with
// every page drawn at up to 2.5×: moving through four big PDFs can take several GB and get Chrome killed).
const MOVES = !arg("no-moves", false);
const WORK = path.join(process.env.PDF_PERF_DIR ?? path.join(tmpdir(), "alhc-pdf-perf"));
mkdirSync(WORK, { recursive: true });
const log = (...a) => console.error("[pdf-perf]", ...a);

// ------------------------------------------------------------------------------------------------
// Test PDFs (hand-written: a catalog, a page tree, and per page an image XObject + a content stream)
// ------------------------------------------------------------------------------------------------
const { createCanvas } = load("@napi-rs/canvas");

const scans = new Map();
function scanJpeg(n, width, height, quality) {
  // Four different scans, reused (drawing one takes a while); each page still stores its own copy.
  const key = `${n % 4}|${width}|${height}|${quality}`;
  if (!scans.has(key)) scans.set(key, drawScan(n % 4, width, height, quality));
  return scans.get(key);
}

function drawScan(n, width, height, quality) {
  const canvas = createCanvas(width, height);
  const g = canvas.getContext("2d");
  g.fillStyle = "#fbfaf7";
  g.fillRect(0, 0, width, height);
  // Photographs and gradients compress like a designer's export, not like a blank page.
  let seed = n * 9973 + 17;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < 60; i++) {
    const grad = g.createLinearGradient(rnd() * width, rnd() * height, rnd() * width, rnd() * height);
    grad.addColorStop(0, `hsl(${Math.floor(rnd() * 360)},60%,${30 + rnd() * 40}%)`);
    grad.addColorStop(1, `hsl(${Math.floor(rnd() * 360)},60%,${30 + rnd() * 40}%)`);
    g.fillStyle = grad;
    g.globalAlpha = 0.5;
    g.fillRect(rnd() * width, rnd() * height, rnd() * width * 0.6, rnd() * height * 0.4);
  }
  g.globalAlpha = 1;
  const img = g.getImageData(0, 0, width, height);
  for (let i = 0; i < img.data.length; i += 4) {
    const d = (rnd() - 0.5) * 14;
    img.data[i] += d;
    img.data[i + 1] += d;
    img.data[i + 2] += d;
  }
  g.putImageData(img, 0, 0);
  g.fillStyle = "#111";
  g.font = "bold 64px sans-serif";
  g.fillText(`Scan ${n + 1}`, 80, 140);
  return canvas.encodeSync("jpeg", quality);
}

// `grouped`: every page's dictionary right after the page tree (as files with object streams, or linearized
// ones, keep them together); else each page's dictionary, contents, and image in a row (Chrome's, Word's,
// LibreOffice's exports). It matters to pdf.js: opening a file reads the last page's dictionary, and
// reaching it walks every page dictionary before it.
function writePdf(file, pages, grouped = false) {
  const W = 612;
  const H = 792;
  const parts = [];
  const offsets = [];
  let size = 0;
  const push = (b) => {
    const buf = typeof b === "string" ? Buffer.from(b, "latin1") : b;
    parts.push(buf);
    size += buf.length;
  };
  const obj = (num, body) => {
    offsets[num] = size;
    push(`${num} 0 obj\n`);
    for (const b of body) push(b);
    push("\nendobj\n");
  };
  push("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
  const pageObj = (i) => 4 + i * 3;
  obj(1, ["<< /Type /Catalog /Pages 2 0 R >>"]);
  obj(2, [`<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${pageObj(i)} 0 R`).join(" ")}] >>`]);
  obj(3, ["<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]);
  const pageDict = (p) =>
    obj(p, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${p + 1} 0 R /Resources << /Font << /F1 3 0 R >> /XObject << /Im0 ${p + 2} 0 R >> >> >>`]);
  if (grouped) for (let i = 0; i < pages; i++) pageDict(pageObj(i));
  for (let i = 0; i < pages; i++) {
    const p = pageObj(i);
    const jpeg = scanJpeg(i, 1275, 1650, 55);
    const content = zlib.deflateSync(Buffer.from(`q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q BT /F1 10 Tf 36 24 Td (ALHC test page ${i + 1} of ${pages}) Tj ET`, "latin1"));
    if (!grouped) pageDict(p);
    obj(p + 1, [`<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`, content, "\nendstream"]);
    obj(p + 2, [`<< /Type /XObject /Subtype /Image /Width 1275 /Height 1650 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, "\nendstream"]);
  }
  const count = 4 + pages * 3;
  const xref = size;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) push(`${String(offsets[n]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  writeFileSync(file, Buffer.concat(parts));
}

const FILES = [
  { id: "a1111111-1111-4111-8111-000000000001", name: "one-page.pdf", pages: 1 },
  { id: "a1111111-1111-4111-8111-000000000002", name: "long-150-pages.pdf", pages: 150 },
  { id: "a1111111-1111-4111-8111-000000000003", name: "deck-30-pages.pdf", pages: 30 },
  { id: "a1111111-1111-4111-8111-000000000004", name: "long-150-pages-grouped.pdf", pages: 150, grouped: true },
];
for (const f of FILES) {
  const pdf = path.join(WORK, f.name);
  if (!existsSync(pdf)) writePdf(pdf, f.pages, f.grouped);
  const thumb = path.join(WORK, `thumb-${f.id}.jpg`);
  if (!existsSync(thumb)) writeFileSync(thumb, scanJpeg(0, 1200, 1553, 75));
  f.bytes = statSync(pdf).size;
  log(`${f.name}: ${f.pages} pages, ${(f.bytes / 1048576).toFixed(1)} MB`);
}

// ------------------------------------------------------------------------------------------------
// Bundles: the real components, before and after
// ------------------------------------------------------------------------------------------------
const { build } = await import(load.resolve("rolldown"));
const WEB = path.join(ROOT, "apps/web");

function sourceTree(label) {
  if (label === "after") return path.join(WEB, "src");
  // Before: the app's src as of BEFORE_REF (only the files the bundle reaches matter).
  const dir = path.join(WORK, `src-${BEFORE_REF}`);
  if (!existsSync(path.join(dir, "apps/web/src"))) {
    mkdirSync(dir, { recursive: true });
    const tar = path.join(WORK, `src-${BEFORE_REF}.tar`);
    execFileSync("git", ["-C", ROOT, "archive", "-o", tar, BEFORE_REF, "apps/web/src", "packages/core/src"]);
    execFileSync("tar", ["-x", "-f", tar, "-C", dir]);
  }
  return dir;
}

async function bundle(label) {
  const out = path.join(WORK, `bundle-${label}`);
  rmSync(out, { recursive: true, force: true });
  const tree = sourceTree(label);
  const webSrc = label === "after" ? tree : path.join(tree, "apps/web/src");
  const coreSrc = label === "after" ? path.join(ROOT, "packages/core/src") : path.join(tree, "packages/core/src");
  const entry = path.join(WORK, `entry-${label}.tsx`);
  writeFileSync(
    entry,
    `import { createRoot } from "react-dom/client";
import { useState } from "react";
import * as overlay from "@/components/file-preview-overlay";
const files = window.__FILES__;
function App() {
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  window.__open = (n) => { setIndex(n); setOpen(true); };
  window.__close = () => setOpen(false);
  return open ? <overlay.FilePreviewOverlay files={files} index={index} onIndex={setIndex} onClose={() => setOpen(false)} /> : null;
}
window.__warm = (n) => (overlay.warmFilePreview ? (overlay.warmFilePreview(files[n]), true) : false);
window.__warmIdle = () => (overlay.warmPdfViewer ? (overlay.warmPdfViewer(), true) : false);
createRoot(document.getElementById("root")).render(<App />);
`,
  );
  const stub = path.join(WORK, "next-link-stub.tsx");
  writeFileSync(stub, `export default function Link({ href, children, ...rest }) { return <a href={href} {...rest}>{children}</a>; }\n`);
  await build({
    input: entry,
    cwd: ROOT,
    platform: "browser",
    transform: {
      jsx: { runtime: "automatic" },
      define: { "process.env.NODE_ENV": '"production"' },
    },
    plugins: [
      {
        name: "alias",
        resolveId(source) {
          const file = (base) => [".tsx", ".ts", "/index.tsx", "/index.ts"].map((x) => base + x).find((f) => existsSync(f)) ?? null;
          if (source.startsWith("@/")) return file(path.join(webSrc, source.slice(2)));
          if (source.startsWith("@alhc/core/")) return file(path.join(coreSrc, source.slice("@alhc/core/".length)));
          if (source === "next/link") return stub;
          // Packages resolve from the app's folder (the before tree is a copy outside the repo).
          if (/^[@a-z]/i.test(source)) return this.resolve(source, path.join(WEB, "src/app/layout.tsx"), { skipSelf: true });
          return null;
        },
      },
    ],
    output: { dir: out, format: "esm", minify: true },
    logLevel: "silent",
  });
  return out;
}

async function css() {
  const file = path.join(WORK, "app.css");
  if (existsSync(file)) return file;
  const postcss = load(load.resolve("postcss", { paths: [WEB] }));
  const tailwind = load(load.resolve("@tailwindcss/postcss", { paths: [WEB] }));
  const from = path.join(WEB, "src/app/globals.css");
  const result = await postcss([tailwind({ base: WEB })]).process(readFileSync(from, "utf8"), { from });
  writeFileSync(file, result.css);
  return file;
}

// ------------------------------------------------------------------------------------------------
// The two servers
// ------------------------------------------------------------------------------------------------
const pdfjsDir = path.dirname(load.resolve("pdfjs-dist/package.json"));
const PDFJS_VERSION = load("pdfjs-dist/package.json").version;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let bundles = {};
const cssFile = await css();
let storageOrigin = "";

function serveFile(res, file, type, req, extra = {}) {
  const size = statSync(file).size;
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  const headers = { "Content-Type": type, "Accept-Ranges": "bytes", ...extra };
  if (range) {
    const start = Number(range[1]);
    const end = range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
    res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
    res.end(readFileSync(file).subarray(start, end + 1));
    return end - start + 1;
  }
  res.writeHead(200, { ...headers, "Content-Length": size });
  res.end(readFileSync(file));
  return size;
}

const storage = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (process.env.PDF_PERF_DEBUG) log("storage", req.method, req.url.slice(0, 60), req.headers.range ?? "");
  const cors = {
    "Access-Control-Allow-Origin": "*",
    ...(EXPOSE ? { "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Type" } : {}),
    "Cache-Control": "max-age=3600",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, { ...cors, "Access-Control-Allow-Headers": "range", "Access-Control-Allow-Methods": "GET" });
    return res.end();
  }
  const name = url.pathname.replace(/^\/object\/sign\//, "");
  const file = path.join(WORK, path.basename(name));
  if (!existsSync(file)) {
    res.writeHead(404, cors);
    return res.end();
  }
  serveFile(res, file, name.endsWith(".jpg") ? "image/jpeg" : "application/pdf", req, cors);
});

const sign = (name) => `${storageOrigin}/object/sign/${name}?token=${randomBytes(12).toString("hex")}`;
const app = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (process.env.PDF_PERF_DEBUG) log("app", req.method, req.url.slice(0, 100));
  const variant = url.searchParams.get("v") ?? req.headers.referer?.match(/[?&]v=(\w+)/)?.[1] ?? "after";
  if (url.pathname === "/") {
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end(`<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body class="bg-white">
<div id="root"></div><script>window.__FILES__=${JSON.stringify(FILES.map((f) => ({ id: f.id, fileName: f.name, contentType: "application/pdf", sizeBytes: f.bytes, taskId: "b2222222-2222-4222-8222-000000000001" })))};</script>
<script type="module" src="/bundle/${variant}/entry-${variant}.js"></script></body></html>`);
  }
  if (url.pathname === "/app.css") return serveFile(res, cssFile, "text/css", req);
  if (url.pathname.startsWith("/bundle/")) {
    const [, , v, ...rest] = url.pathname.split("/");
    const file = path.join(bundles[v], ...rest);
    if (!existsSync(file)) {
      res.writeHead(404);
      return res.end();
    }
    return serveFile(res, file, "text/javascript", req);
  }
  if (url.pathname.startsWith("/pdfjs/")) {
    // The static copy scripts/copy-pdf-worker.mjs makes (versioned name).
    return serveFile(res, path.join(pdfjsDir, "build/pdf.worker.min.mjs"), "text/javascript", req, { "Cache-Control": "public, max-age=31536000, immutable" });
  }
  const m = /^\/attachments\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (m) {
    const file = FILES.find((f) => f.id === m[1]);
    if (!file) {
      res.writeHead(404);
      return res.end();
    }
    const json = url.searchParams.get("json") === "1";
    const thumb = url.searchParams.get("thumb") === "1";
    // The real route's Supabase calls in a row (see the top of this file).
    await sleep(SERVER_RTT * (thumb ? 2 : json ? 3 : 4));
    const target = sign(thumb ? `thumb-${file.id}.jpg` : file.name);
    if (thumb && process.env.NO_THUMBS) {
      res.writeHead(404, { "Content-Type": "application/json" });
      return res.end('{"error":"No thumbnail"}');
    }
    if (json) {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "private, no-store" });
      return res.end(JSON.stringify({ url: target, expiresAt: new Date(Date.now() + 3595_000).toISOString() }));
    }
    res.writeHead(302, { Location: target, "Cache-Control": "private, no-store" });
    return res.end();
  }
  if (url.pathname === "/api/review-thumbnails") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end('{"thumbnails":{}}');
  }
  res.writeHead(404);
  res.end();
});

await new Promise((r) => storage.listen(0, "127.0.0.1", r));
await new Promise((r) => app.listen(0, "127.0.0.1", r));
storageOrigin = `http://localhost:${storage.address().port}`;
const APP = `http://127.0.0.1:${app.address().port}`;

// ------------------------------------------------------------------------------------------------
// Measuring
// ------------------------------------------------------------------------------------------------
function waitFor(page, t0) {
  return page.evaluate(
    (t0) =>
      new Promise((resolve) => {
        const out = { placeholder: null, page1: null };
        const painted = (canvas) => {
          if (!canvas || canvas.width < 2) return false;
          try {
            const g = canvas.getContext("2d");
            // A few points: any pixel drawn by pdf.js.
            for (const [fx, fy] of [[0.5, 0.5], [0.3, 0.3], [0.7, 0.6]]) {
              const d = g.getImageData(Math.floor(canvas.width * fx), Math.floor(canvas.height * fy), 1, 1).data;
              if (d[3] > 0) return true;
            }
          } catch {
            return false;
          }
          return false;
        };
        const tick = () => {
          const now = performance.now();
          const img = document.querySelector("[data-file-preview-pdf] img[data-pdf-thumb]");
          if (out.placeholder === null && img && img.complete && img.naturalWidth > 0) out.placeholder = Math.round(now - t0);
          if (out.page1 === null && painted(document.querySelector('[data-file-preview-pdf] canvas[aria-label="Page 1"]'))) out.page1 = Math.round(now - t0);
          if (out.page1 !== null || now - t0 > 30000) return resolve(out);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    t0,
  );
}

async function openAndTime(page, index) {
  const t0 = await page.evaluate((i) => {
    const t = performance.now();
    window.__open(i);
    return t;
  }, index);
  return waitFor(page, t0);
}

async function stepAndTime(page) {
  const t0 = await page.evaluate(() => {
    const t = performance.now();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    return t;
  });
  return waitFor(page, t0);
}

async function freshPage(browser, variant) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  // Bytes Chrome received from Storage (counted in the browser, so a response it cut short counts only what
  // arrived; the pdf.js worker's own requests would not be here, but pdf.js fetches from the page).
  const counter = { storage: 0 };
  const storageRequests = new Set();
  cdp.on("Network.requestWillBeSent", (e) => {
    if (e.request.url.startsWith(storageOrigin)) storageRequests.add(e.requestId);
  });
  cdp.on("Network.dataReceived", (e) => {
    if (storageRequests.has(e.requestId)) counter.storage += e.encodedDataLength || e.dataLength;
  });
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: LATENCY,
    downloadThroughput: (MBPS * 1_000_000) / 8,
    uploadThroughput: (MBPS * 1_000_000) / 8,
  });
  page.on("pageerror", (e) => log("page error:", e.message));
  page.on("console", (m) => m.type() === "error" && log("console:", m.text().slice(0, 200)));
  page.on("response", (r) => r.status() >= 400 && log("http", r.status(), r.url().slice(0, 120)));
  page.on("requestfailed", (r) => log("failed", r.url().slice(0, 120), r.failure()?.errorText));
  await page.goto(`${APP}/?v=${variant}`);
  await page.waitForFunction(() => typeof window.__open === "function");
  return { context, page, counter };
}

function median(xs) {
  const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  if (!s.length) return null;
  return s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2);
}

async function runVariant(browser, variant) {
  const samples = { cold: {}, hover: {}, next: {}, back: [], reopen: [], storageKbBeforePage1: {}, workersAfterTen: [], heapMbAfterLong: [] };
  for (let r = 0; r < ROUNDS; r++) {
    for (let i = 0; i < FILES.length; i++) {
      if (process.env.PDF_PERF_FILE && String(i) !== process.env.PDF_PERF_FILE) continue;
      // Cold: a new browser profile, the overlay asked to open (nothing warmed).
      {
        const { context, page, counter } = await freshPage(browser, variant);
        counter.storage = 0;
        const t = await openAndTime(page, i);
        const storageKb = Math.round(counter.storage / 1024);
        if (process.env.PDF_PERF_DEBUG) log("rendered canvases", await page.evaluate(() => { const box = document.querySelector("[data-file-preview-pdf]"); return { drawn: [...document.querySelectorAll("[data-file-preview-pdf] canvas")].filter((c) => c.width !== 300).length, boxH: box?.clientHeight, scrollH: box?.scrollHeight }; }));
        (samples.cold[FILES[i].name] ??= []).push(t);
        log(variant, "cold", FILES[i].name, JSON.stringify(t));
        (samples.storageKbBeforePage1[FILES[i].name] ??= []).push(storageKb);
        if (FILES[i].pages === 150) {
          await sleep(3000);
          const heap = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
          if (heap) samples.heapMbAfterLong.push(Math.round(heap / 1048576));
        }
        await context.close();
      }
      // Hover: what the Files page does when the pointer rests on a row (and when it goes idle), ~300 ms
      // before the click. The before code has nothing to warm.
      {
        const { context, page } = await freshPage(browser, variant);
        await page.evaluate((n) => {
          window.__warmIdle();
          window.__warm(n);
        }, i);
        await sleep(300);
        const t = await openAndTime(page, i);
        (samples.hover[FILES[i].name] ??= []).push(t);
        await context.close();
      }
    }
    // Moving through the files with → and back with ←, and closing / reopening the same one.
    if (MOVES) {
      const { context, page } = await freshPage(browser, variant);
      await openAndTime(page, 0);
      // Each → after the file on screen has been shown for 1.5 s (time for the next one to be fetched ahead).
      for (let n = 1; n < FILES.length; n++) {
        await sleep(1500);
        (samples.next[`to ${FILES[n].name}`] ??= []).push(await stepAndTime(page));
      }
      await sleep(500);
      const tb = await page.evaluate(() => {
        const t = performance.now();
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
        return t;
      });
      samples.back.push(await waitFor(page, tb));
      await page.evaluate(() => window.__close());
      await sleep(300);
      samples.reopen.push(await openAndTime(page, 1));
      for (let k = 0; k < 10; k++) {
        await stepAndTime(page);
      }
      await sleep(500);
      samples.workersAfterTen.push(page.workers().length);
      await context.close();
    }
  }
  const sum = (list) => ({ placeholder: median(list.map((t) => t.placeholder)), page1: median(list.map((t) => t.page1)) });
  return {
    medians: {
      cold: Object.fromEntries(Object.entries(samples.cold).map(([k, v]) => [k, sum(v)])),
      hover: Object.fromEntries(Object.entries(samples.hover).map(([k, v]) => [k, sum(v)])),
      next: Object.fromEntries(Object.entries(samples.next).map(([k, v]) => [k, sum(v)])),
      back: sum(samples.back),
      reopen: sum(samples.reopen),
      storageKbBeforePage1: Object.fromEntries(Object.entries(samples.storageKbBeforePage1).map(([k, v]) => [k, median(v)])),
      workersAfterTen: median(samples.workersAfterTen),
      heapMbAfterLong: median(samples.heapMbAfterLong),
    },
    samples,
  };
}

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const result = {
  setup: {
    beforeRef: BEFORE_REF,
    latencyMs: LATENCY,
    mbps: MBPS,
    serverRttMs: SERVER_RTT,
    rangeHeadersExposed: EXPOSE,
    rounds: ROUNDS,
    moves: MOVES,
    files: FILES.map((f) => ({ name: f.name, pages: f.pages, grouped: Boolean(f.grouped), mb: Math.round((f.bytes / 1048576) * 10) / 10 })),
    pdfjs: PDFJS_VERSION,
  },
};
try {
  for (const variant of ONLY ? [ONLY] : ["before", "after"]) {
    bundles[variant] = await bundle(variant);
    log(`bundled ${variant}`);
    result[variant] = await runVariant(browser, variant);
  }
} finally {
  await browser.close();
  app.close();
  storage.close();
}
console.log(JSON.stringify(result, null, 2));
