import type { HeaderRule } from "./security-headers";

// Batch 47 (note 17): the pdf.js worker's static copy is named by pdf.js's version
// (scripts/copy-pdf-worker.mjs), so browsers may keep it for good: a PDF preview never waits to download it
// again. (next.config.ts adds it after the security headers.)
export const PDF_WORKER_CACHE_RULE: HeaderRule = {
  source: "/pdfjs/:file*",
  headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
};
