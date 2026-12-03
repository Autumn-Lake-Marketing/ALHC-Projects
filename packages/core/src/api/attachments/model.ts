// Big move 1: the attachments area's types (no database; safe in the browser).

// A file in the private task-attachments bucket, as its metadata row describes it.
export type StoredFile = { storagePath: string; fileName: string; contentType: string | null };

// A task attachment's file details (the review email and its thumbnails read these).
export type AttachmentFileRow = {
  id: string;
  file_name: string;
  content_type: string | null;
  storage_path: string;
  size_bytes: number;
};

// Batch 47 (note 17): GET /attachments/<id>?json=1 — the signed link the route would redirect to, with when
// it stops working (the server's clock), so the browser can reuse it (query/attachment-links.ts).
// `expiresIn` = seconds it had left when it was answered: the browser counts from its own clock with it, so a
// device whose clock is behind the server's never keeps a link past its real expiry.
export type SignedFileLink = { url: string; expiresAt: string; expiresIn?: number };
