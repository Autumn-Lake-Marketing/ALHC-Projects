// Batch 47 (note 17): signed links to task files, kept in memory until shortly before they expire.
//
// Every open of a file used to go through GET /attachments/<id> (a 302 to a fresh signed link of the
// private bucket), so each open paid the route's reads plus a redirect, and the link changed every time:
// the browser's own HTTP cache never hit. GET /attachments/<id>?json=1[&media=1|&thumb=1|&preview=1]
// answers the same signed link as JSON with its expiry; this cache reuses it until `expiresAt` minus a
// margin (the server's clock may be ahead of this device's; a link must still be good when it's used), so
// reopening a file, going back to the previous one, or a prefetch for the next one costs nothing and the
// bytes come from the browser's cache.
//
// Framework-free (packages/core/src/query/): a desktop app reuses it over the same route. The links are the
// person's own (the route signs with their session; RLS and Storage policies decide); the browser client
// clears this cache when a different person signs in (browser-client.ts).

import { getJson } from "./transport";
import type { SignedFileLink } from "../api/attachments/model";

// media = the file to show (PDFs, videos; hour-long links), preview = images inline, thumb = a small picture
// of it (an image itself, else the thumbnail drawn of a PDF's first page).
export type LinkMode = "media" | "thumb" | "preview";

// How long before its deadline a link stops being handed out: room for the request that uses it. A PDF keeps
// reading byte ranges with its link while it stays open (pages scrolled to later), so a media link (an hour
// long) is handed out only while 20 minutes of it are left; pictures load at once.
export const LINK_MARGIN_MS: Record<LinkMode, number> = { media: 20 * 60_000, thumb: 60_000, preview: 60_000 };
// A file with no link (404: no thumbnail yet, or gone) is asked again after this long.
export const MISSING_TTL_MS = 60_000;
export const MAX_LINKS = 200;

type Entry = { link: SignedFileLink | null; at: number };

const links = new Map<string, Entry>();
const inFlight = new Map<string, Promise<SignedFileLink | null>>();
let generation = 0;

const keyOf = (id: string, mode: LinkMode) => `${id}|${mode}`;

// Pure: when a link stops working on this device's clock. `expiresAt` is the server's clock; with
// `expiresIn` (seconds left when it was answered) the link also counts from when it arrived here (`at`), and
// the earlier of the two wins — so a device whose clock runs behind the server's never keeps a link past its
// real expiry (one whose clock runs ahead only asks again a little early). NaN when it can't be read.
export function linkDeadline(link: SignedFileLink, at: number): number {
  const expires = Date.parse(link.expiresAt);
  if (!Number.isFinite(expires)) return Number.NaN;
  const left = link.expiresIn;
  if (typeof left === "number" && Number.isFinite(left) && left >= 0) return Math.min(expires, at + left * 1000);
  return expires;
}

// Pure: whether a cached answer can still be handed out at `now`. A link is good until its deadline minus the
// mode's margin; a "none" answer for MISSING_TTL_MS. Unparseable expiries are never good.
export function linkStillGood(entry: Entry | undefined, mode: LinkMode, now: number): boolean {
  if (!entry) return false;
  if (entry.link === null) return now - entry.at < MISSING_TTL_MS;
  const deadline = linkDeadline(entry.link, entry.at);
  if (!Number.isFinite(deadline)) return false;
  return now < deadline - LINK_MARGIN_MS[mode];
}

export function attachmentLinkPath(id: string, mode: LinkMode): string {
  return `/attachments/${encodeURIComponent(id)}?json=1&${mode}=1`;
}

// The cached link, if one is still good (synchronous: lets a view draw at once).
export function peekAttachmentLink(id: string, mode: LinkMode, now = Date.now()): SignedFileLink | null | undefined {
  const entry = links.get(keyOf(id, mode));
  if (!linkStillGood(entry, mode, now)) return undefined;
  // Least recently used goes first when the cache is full.
  links.delete(keyOf(id, mode));
  links.set(keyOf(id, mode), entry!);
  return entry!.link;
}

function remember(key: string, entry: Entry) {
  links.delete(key);
  links.set(key, entry);
  while (links.size > MAX_LINKS) {
    const oldest = links.keys().next().value;
    if (oldest === undefined) break;
    links.delete(oldest);
  }
}

function parseLink(body: unknown): SignedFileLink | null {
  if (!body || typeof body !== "object") return null;
  const { url, expiresAt, expiresIn } = body as Record<string, unknown>;
  if (typeof url !== "string" || typeof expiresAt !== "string" || !Number.isFinite(Date.parse(expiresAt))) return null;
  return typeof expiresIn === "number" && Number.isFinite(expiresIn) && expiresIn >= 0 ? { url, expiresAt, expiresIn } : { url, expiresAt };
}

// A signed link to the file (null when there is none: no thumbnail, gone, or unreadable). Two callers asking
// at once share one request; a failure (network, 5xx) isn't remembered, so the next call asks again.
export function getAttachmentLink(id: string, mode: LinkMode, { signal }: { signal?: AbortSignal } = {}): Promise<SignedFileLink | null> {
  const key = keyOf(id, mode);
  const cached = peekAttachmentLink(id, mode);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const asked = generation;
  // The shared request isn't tied to one caller's signal (another caller may still want it); an aborted
  // caller just stops waiting.
  const request = getJson<unknown>(attachmentLinkPath(id, mode), { notFoundAsNull: true })
    .then((body) => {
      const link = body === null ? null : parseLink(body);
      if (asked === generation) remember(key, { link, at: Date.now() });
      return link;
    })
    .finally(() => {
      if (inFlight.get(key) === request) inFlight.delete(key);
    });
  inFlight.set(key, request);
  if (!signal) return request;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    request.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

// A link learned another way (the thumbnail route answers the one it just drew).
export function rememberAttachmentLink(id: string, mode: LinkMode, link: SignedFileLink) {
  if (parseLink(link)) remember(keyOf(id, mode), { link, at: Date.now() });
}

// Forget a link the browser couldn't use (it expired early, or Storage refused it).
export function forgetAttachmentLink(id: string, mode: LinkMode) {
  links.delete(keyOf(id, mode));
}

// Another person signed in (or signed out): nobody keeps someone else's links.
export function clearAttachmentLinks() {
  generation += 1;
  links.clear();
  inFlight.clear();
}
