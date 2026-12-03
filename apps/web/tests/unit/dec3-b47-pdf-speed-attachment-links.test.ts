// Batch 47 (note 17): signed file links kept in memory until shortly before they expire
// (query/attachment-links.ts) — the expiry rule, reuse, one request for callers asking at once, "none"
// answers, failures, the size cap, and clearing for another person.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  attachmentLinkPath,
  clearAttachmentLinks,
  forgetAttachmentLink,
  getAttachmentLink,
  LINK_MARGIN_MS,
  linkDeadline,
  linkStillGood,
  MAX_LINKS,
  MISSING_TTL_MS,
  peekAttachmentLink,
  rememberAttachmentLink,
} from "@alhc/core/query/attachment-links";
import { configureTransport } from "@alhc/core/query/transport";

const NOW = Date.parse("2026-12-03T10:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

test("a link is handed out until its expiry minus the mode's margin, never after", () => {
  const link = { url: "https://storage.example/a?token=1", expiresAt: iso(NOW + 10 * 60_000) };
  const entry = { link, at: NOW };
  // thumb / preview: one minute of margin.
  assert.equal(linkStillGood(entry, "thumb", NOW), true);
  assert.equal(linkStillGood(entry, "thumb", NOW + 10 * 60_000 - LINK_MARGIN_MS.thumb - 1), true);
  assert.equal(linkStillGood(entry, "thumb", NOW + 10 * 60_000 - LINK_MARGIN_MS.thumb), false, "inside the margin: ask again");
  assert.equal(linkStillGood(entry, "preview", NOW + 9.5 * 60_000), false);
  // media (a PDF keeps reading ranges while it's open): twenty minutes of margin.
  assert.equal(LINK_MARGIN_MS.media, 20 * 60_000);
  assert.equal(linkStillGood(entry, "media", NOW), false, "ten minutes left is too little for a PDF");
  const hour = { link: { url: link.url, expiresAt: iso(NOW + 60 * 60_000) }, at: NOW };
  assert.equal(linkStillGood(hour, "media", NOW + 40 * 60_000 - 1), true);
  assert.equal(linkStillGood(hour, "media", NOW + 40 * 60_000), false);
  assert.equal(linkStillGood(hour, "media", NOW + 61 * 60_000), false, "long expired");
});

test("a 'none' answer is kept a minute; an unreadable expiry or nothing at all is never good", () => {
  assert.equal(linkStillGood({ link: null, at: NOW }, "thumb", NOW + MISSING_TTL_MS - 1), true);
  assert.equal(linkStillGood({ link: null, at: NOW }, "thumb", NOW + MISSING_TTL_MS), false);
  assert.equal(linkStillGood({ link: { url: "https://x", expiresAt: "soon" }, at: NOW }, "media", NOW), false);
  assert.equal(linkStillGood(undefined, "media", NOW), false);
});

test("with expiresIn the link counts on this device's clock: a clock behind the server's never outlives the link", () => {
  // The server says the link ends at 10:10 (its clock) with 600 s left; this device's clock is 10 minutes behind
  // (it reads 09:50 when the answer arrives). Without expiresIn it would be handed out until ~10:09 local,
  // ten minutes after Storage stopped taking it.
  const behind = NOW - 10 * 60_000;
  const link = { url: "https://storage.example/a", expiresAt: iso(NOW + 10 * 60_000), expiresIn: 600 };
  assert.equal(linkDeadline(link, behind), behind + 600_000);
  assert.equal(linkStillGood({ link, at: behind }, "thumb", behind + 600_000 - LINK_MARGIN_MS.thumb - 1), true);
  assert.equal(linkStillGood({ link, at: behind }, "thumb", behind + 600_000 - LINK_MARGIN_MS.thumb), false);
  assert.equal(linkStillGood({ link, at: behind }, "thumb", NOW + 5 * 60_000), false, "past the real expiry on this clock");
  // A clock ahead of the server's: expiresAt is the earlier one, so it's simply asked again early.
  const ahead = NOW + 3 * 60_000;
  assert.equal(linkDeadline(link, ahead), NOW + 10 * 60_000);
  // Without expiresIn (older answers), or with a bad one, expiresAt alone.
  assert.equal(linkDeadline({ url: "u", expiresAt: iso(NOW + 60_000) }, behind), NOW + 60_000);
  assert.equal(linkDeadline({ url: "u", expiresAt: iso(NOW + 60_000), expiresIn: -4 }, behind), NOW + 60_000);
  assert.ok(Number.isNaN(linkDeadline({ url: "u", expiresAt: "later" }, NOW)));
});

test("the route path asks for JSON in the given mode", () => {
  assert.equal(attachmentLinkPath("a1", "media"), "/attachments/a1?json=1&media=1");
  assert.equal(attachmentLinkPath("a1", "thumb"), "/attachments/a1?json=1&thumb=1");
  assert.equal(attachmentLinkPath("a/b", "preview"), "/attachments/a%2Fb?json=1&preview=1");
});

type Call = { url: string };
let calls: Call[] = [];
let answer: (url: string) => Response | Promise<Response>;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  clearAttachmentLinks();
  calls = [];
  answer = () => json({ url: "https://storage.example/f?token=1", expiresAt: iso(Date.now() + 3_600_000) });
  configureTransport({
    baseUrl: "",
    fetch: (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push({ url });
      return answer(url);
    }) as typeof fetch,
  });
});

test("a link is fetched once and reused while good; two callers at once share one request", async () => {
  const [a, b] = await Promise.all([getAttachmentLink("f1", "media"), getAttachmentLink("f1", "media")]);
  assert.equal(calls.length, 1, "one request for both");
  assert.deepEqual(a, b);
  assert.equal(calls[0].url, "/attachments/f1?json=1&media=1");
  const again = await getAttachmentLink("f1", "media");
  assert.equal(calls.length, 1, "served from memory");
  assert.equal(again?.url, "https://storage.example/f?token=1");
  assert.deepEqual(peekAttachmentLink("f1", "media"), again);
  // Each mode is its own link.
  await getAttachmentLink("f1", "thumb");
  assert.equal(calls.length, 2);
});

test("a link close to its expiry is asked for again", async () => {
  answer = () => json({ url: "https://storage.example/old", expiresAt: iso(Date.now() + 30_000) });
  await getAttachmentLink("f2", "thumb");
  assert.equal(peekAttachmentLink("f2", "thumb"), undefined, "inside the margin already");
  answer = () => json({ url: "https://storage.example/new", expiresAt: iso(Date.now() + 600_000) });
  const fresh = await getAttachmentLink("f2", "thumb");
  assert.equal(calls.length, 2);
  assert.equal(fresh?.url, "https://storage.example/new");
});

test("404 is 'none' (remembered a minute); a failure isn't remembered", async () => {
  answer = () => json({ error: "No thumbnail" }, 404);
  assert.equal(await getAttachmentLink("f3", "thumb"), null);
  assert.equal(await getAttachmentLink("f3", "thumb"), null);
  assert.equal(calls.length, 1, "the none answer is reused");
  assert.equal(peekAttachmentLink("f3", "thumb"), null);
  assert.equal(peekAttachmentLink("f3", "thumb", Date.now() + MISSING_TTL_MS + 1), undefined, "asked again after a minute");

  answer = () => json({ error: "boom" }, 500);
  await assert.rejects(getAttachmentLink("f4", "media"));
  answer = () => json({ url: "https://storage.example/ok", expiresAt: iso(Date.now() + 3_600_000) });
  assert.equal((await getAttachmentLink("f4", "media"))?.url, "https://storage.example/ok");
  assert.equal(calls.length, 3, "the failed answer wasn't kept");
});

test("expiresIn from the route is kept and used", async () => {
  answer = () => json({ url: "https://storage.example/short", expiresAt: iso(Date.now() + 3_600_000), expiresIn: 30 });
  const link = await getAttachmentLink("f-skew", "thumb");
  assert.equal(link?.expiresIn, 30);
  assert.equal(peekAttachmentLink("f-skew", "thumb"), undefined, "30 s left is inside the margin, whatever expiresAt says");
});

test("an answer without a usable link counts as none", async () => {
  answer = () => json({ url: 42, expiresAt: "never" });
  assert.equal(await getAttachmentLink("f5", "preview"), null);
});

test("an aborted caller stops waiting; the shared request still lands for the others", async () => {
  let release!: () => void;
  answer = () =>
    new Promise<Response>((resolve) => {
      release = () => resolve(json({ url: "https://storage.example/slow", expiresAt: iso(Date.now() + 600_000) }));
    });
  const controller = new AbortController();
  const aborted = getAttachmentLink("f6", "media", { signal: controller.signal });
  const other = getAttachmentLink("f6", "media");
  controller.abort(new Error("moved on"));
  await assert.rejects(aborted, /moved on/);
  release();
  assert.equal((await other)?.url, "https://storage.example/slow");
  assert.equal(calls.length, 1);
});

test("at most MAX_LINKS are kept, the least recently used going first", () => {
  const link = { url: "https://storage.example/x", expiresAt: iso(Date.now() + 3_600_000) };
  for (let i = 0; i < MAX_LINKS; i++) rememberAttachmentLink(`id-${i}`, "media", link);
  // Using the oldest keeps it.
  assert.ok(peekAttachmentLink("id-0", "media"));
  rememberAttachmentLink("id-new", "media", link);
  assert.ok(peekAttachmentLink("id-0", "media"), "recently used stays");
  assert.equal(peekAttachmentLink("id-1", "media"), undefined, "the least recently used went");
  assert.ok(peekAttachmentLink("id-new", "media"));
});

test("forgetting one link, and clearing every link for another person", async () => {
  await getAttachmentLink("f7", "media");
  forgetAttachmentLink("f7", "media");
  assert.equal(peekAttachmentLink("f7", "media"), undefined);
  await getAttachmentLink("f8", "media");
  assert.ok(peekAttachmentLink("f8", "media"), "kept before the clear");
  // A request in flight when the person changes doesn't land in the new person's cache.
  let release!: () => void;
  answer = () =>
    new Promise<Response>((resolve) => {
      release = () => resolve(json({ url: "https://storage.example/theirs", expiresAt: iso(Date.now() + 3_600_000) }));
    });
  const pending = getAttachmentLink("f9", "media");
  clearAttachmentLinks();
  assert.equal(peekAttachmentLink("f8", "media"), undefined, "cleared");
  await new Promise((resolve) => setImmediate(resolve));
  release();
  await pending;
  assert.equal(peekAttachmentLink("f9", "media"), undefined, "a late answer isn't kept");
});
