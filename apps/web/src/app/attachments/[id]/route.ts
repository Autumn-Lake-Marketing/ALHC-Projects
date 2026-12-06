import { NextResponse, type NextRequest } from "next/server";
import { getAttachmentFile, signedFileUrl, signedThumbnailUrl } from "@alhc/core/api/attachments/queries";
import type { SignedFileLink } from "@alhc/core/api/attachments/model";
import { getViewer } from "@alhc/core/api/auth/queries";
import { routeContext } from "@/lib/server/context";

const SIGNED_URL_TTL_SECONDS = 60;
const MEDIA_URL_TTL_SECONDS = 3600;
// Batch 47 (note 17): a link handed out as JSON is reused by the browser (attachment-links.ts) until shortly
// before it expires, so it lives a little longer than a redirect's one-shot link.
const JSON_URL_TTL_SECONDS = 600;

// GET /attachments/<id>            inline for previewable files (PNG, JPEG, GIF, WebP, PDF), else a download
// GET /attachments/<id>?preview=1  same rule; what thumbnails, the lightbox, and the PDF "Open" link use
// GET /attachments/<id>?download   always a download
// GET /attachments/<id>?media=1    the same, plus videos (MP4, WebM, MOV) in the browser's player, with an
//                                  hour-long link so a video keeps playing (Oct 26 notes, batch 3: Reviews)
// GET /attachments/<id>?thumb=1    a small picture of it (Nov 5 note 166: feedback pills): an image itself,
//                                  else the thumbnail drawn when it was sent for approval (a PDF's first
//                                  page); 404 when there is none (the pill shows the file-type icon)
// The metadata row is read with the viewer's client (RLS: Viewer+ on the task), then the browser is
// redirected to a 60-second signed URL of the private bucket. The redirect itself is never cached, so
// every <img> load gets a fresh URL. Inline only when the file name, the recorded type, the storage path,
// and the type Storage will actually serve all agree (signedFileUrl).
//
// Batch 47 (note 17): `json=1` (with any of the above) answers `{ url, expiresAt }` (SignedFileLink)
// instead of the redirect: the same link for the same person, which the browser reuses until shortly before
// `expiresAt` (query/attachment-links.ts), so its own cache serves a file opened again; 404 `{ error }` when
// there is none. The file's row is read beside the viewer check (the row is dropped unless they're allowed).
export async function GET(request: NextRequest, ctx: RouteContext<"/attachments/[id]">) {
  const { id } = await ctx.params;
  const api = await routeContext();
  const [{ user, allowlisted }, row] = await Promise.all([getViewer(api), getAttachmentFile(api, id)]);
  if (!user) return NextResponse.redirect(new URL("/login", request.nextUrl.origin));
  if (!allowlisted) return new NextResponse("Forbidden", { status: 403 });

  const json = request.nextUrl.searchParams.get("json") === "1";
  const attachment = row;
  if (!attachment) return missing(json, "Not found", 404);

  if (request.nextUrl.searchParams.get("thumb") === "1") {
    const seconds = json ? JSON_URL_TTL_SECONDS : SIGNED_URL_TTL_SECONDS;
    const startedAt = Date.now();
    const thumbUrl = await signedThumbnailUrl(api, id, attachment, seconds);
    if (!thumbUrl) return missing(json, "No thumbnail", 404);
    return noStore(json ? NextResponse.json(linkFor(thumbUrl, seconds, startedAt)) : NextResponse.redirect(thumbUrl));
  }

  const wantsDownload = request.nextUrl.searchParams.has("download");
  const media = request.nextUrl.searchParams.get("media") === "1";
  const seconds = media ? MEDIA_URL_TTL_SECONDS : json ? JSON_URL_TTL_SECONDS : SIGNED_URL_TTL_SECONDS;
  const startedAt = Date.now();
  const signedUrl = await signedFileUrl(api, attachment, { download: wantsDownload, media, seconds });
  if (!signedUrl) return missing(json, "Attachment unavailable", 502);

  return noStore(json ? NextResponse.json(linkFor(signedUrl, seconds, startedAt)) : NextResponse.redirect(signedUrl));
}

// The expiry counts from before the link was signed (less a little), so it's never later than Storage's own;
// `expiresIn` (what's left of it now) lets the browser count on its own clock.
function linkFor(url: string, seconds: number, startedAt: number): SignedFileLink {
  const expires = startedAt + (seconds - 5) * 1000;
  return { url, expiresAt: new Date(expires).toISOString(), expiresIn: Math.max(0, Math.floor((expires - Date.now()) / 1000)) };
}

function missing(json: boolean, message: string, status: number) {
  return noStore(json ? NextResponse.json({ error: message }, { status }) : new NextResponse(message, { status }));
}

function noStore(response: NextResponse) {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
