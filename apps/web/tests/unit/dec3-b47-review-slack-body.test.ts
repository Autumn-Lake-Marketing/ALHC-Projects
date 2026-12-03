// Batch 47 review round 3 (Grok F5): the Slack routes read the public body with a cap while streaming, so a
// body sent in chunks with no Content-Length is refused without holding all of it.
import assert from "node:assert/strict";
import { test } from "node:test";

const { readSlackBody } = await import("@/lib/slack-inbound-runtime");

function chunked(parts: string[], onPull?: () => void): Request {
  const encoder = new TextEncoder();
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      onPull?.();
      if (i < parts.length) controller.enqueue(encoder.encode(parts[i++]));
      else controller.close();
    },
  });
  return new Request("https://example.test/api/slack/events", { method: "POST", body, duplex: "half" } as RequestInit);
}

test("a body under the cap reads whole, UTF-8 intact", async () => {
  assert.equal(await readSlackBody(chunked(["token=a&", "text=caf", "é ✓"]), 1000), "token=a&text=café ✓");
});

test("a chunked body past the cap is refused without reading the rest", async () => {
  let pulls = 0;
  const parts = Array.from({ length: 100 }, () => "x".repeat(100));
  assert.equal(await readSlackBody(chunked(parts, () => (pulls += 1)), 250), null);
  assert.ok(pulls < 10, `stopped early (pulled ${pulls} chunks)`);
});

test("a declared length past the cap is refused before reading", async () => {
  const request = new Request("https://example.test/api/slack/events", {
    method: "POST",
    body: "x",
    headers: { "content-length": "5000" },
  });
  assert.equal(await readSlackBody(request, 100), null);
});

test("an empty body reads as empty text", async () => {
  assert.equal(await readSlackBody(new Request("https://example.test/x", { method: "POST" }), 100), "");
});
