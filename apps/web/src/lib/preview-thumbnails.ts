import { rememberAttachmentLink } from "@alhc/core/query/attachment-links";
import { REVIEW_THUMBNAILS_PATH, parseThumbnailResponse } from "@alhc/core/review-thumbnail-shared";

// Batch 47 (note 17): a PDF opened in the Files preview that has no first-page thumbnail yet asks the
// thumbnail route to draw one (POST /api/review-thumbnails, the person's own session: it reads the file and
// stores <task>/thumb-<attachment>.jpg with their own client, so Storage's policies decide — an Editor's
// request stores it, a Viewer's draws nothing). It's drawn once and kept; every later open shows it at once.
// Uploads ask for it too (registerAttachment), so this is the catch-up for older files. Fire and forget:
// the preview never waits for it. Once per file per tab.

const asked = new Set<string>();
const LINK_SECONDS = 3600;

export function requestPreviewThumbnail(taskId: string | undefined, attachmentId: string): void {
  if (!taskId || asked.has(attachmentId)) return;
  asked.add(attachmentId);
  const startedAt = Date.now();
  const expiresAt = new Date(startedAt + LINK_SECONDS * 1000).toISOString();
  void fetch(REVIEW_THUMBNAILS_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ taskId, expiresAt, assets: [{ assetId: attachmentId, attachmentId }] }),
    cache: "no-store",
  })
    .then((response) => (response.ok ? response.json() : null))
    .then((body) => {
      const thumb = parseThumbnailResponse(body).get(attachmentId);
      // The route signs it for at least an hour; the next open uses it without asking again.
      if (thumb) {
        const expires = startedAt + (LINK_SECONDS - 5) * 1000;
        rememberAttachmentLink(attachmentId, "thumb", {
          url: thumb.url,
          expiresAt: new Date(expires).toISOString(),
          expiresIn: Math.max(0, Math.floor((expires - Date.now()) / 1000)),
        });
      }
    })
    .catch(() => undefined);
}
