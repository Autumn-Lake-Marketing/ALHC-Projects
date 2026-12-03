import "server-only";

// Dec 3 batch 47: checking that a request really came from Slack (the inbound routes of the second wave).
// Slack signs every request with the app's signing secret: X-Slack-Signature = "v0=" + hex HMAC-SHA256 of
// "v0:<X-Slack-Request-Timestamp>:<raw body>". The raw body is read before anything parses it, the
// timestamp must be within 5 minutes of now (an old request can't be replayed), and the comparison takes
// the same time whatever the signature says. The secret comes from SLACK_SIGNING_SECRET (never stored by
// the app, never logged).
import { createHmac, timingSafeEqual } from "node:crypto";

export const SLACK_SIGNATURE_TOLERANCE_SECONDS = 300;

export type SlackSignatureHeaders = { timestamp: string | null | undefined; signature: string | null | undefined };

export type SlackVerifyResult = { ok: true } | { ok: false; reason: "missing" | "stale" | "bad_signature" };

export function slackSignature(secret: string, timestamp: string, rawBody: string): string {
  return `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${rawBody}`, "utf8").digest("hex")}`;
}

export function verifySlackRequest(
  secret: string,
  headers: SlackSignatureHeaders,
  rawBody: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): SlackVerifyResult {
  const timestamp = headers.timestamp?.trim() ?? "";
  const signature = headers.signature?.trim() ?? "";
  if (!secret || !timestamp || !signature) return { ok: false, reason: "missing" };
  if (!/^\d{1,12}$/.test(timestamp)) return { ok: false, reason: "stale" };
  if (Math.abs(nowSeconds - Number(timestamp)) > SLACK_SIGNATURE_TOLERANCE_SECONDS) return { ok: false, reason: "stale" };
  if (!/^v0=[0-9a-f]{64}$/.test(signature)) return { ok: false, reason: "bad_signature" };
  const expected = Buffer.from(slackSignature(secret, timestamp, rawBody), "utf8");
  const given = Buffer.from(signature, "utf8");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, reason: "bad_signature" };
  return { ok: true };
}

// The app's signing secret (from the Slack app's Basic Information page), or null while it isn't set.
export function slackSigningSecret(): string | null {
  return process.env.SLACK_SIGNING_SECRET?.trim() || null;
}

export function isSlackSigningConfigured(): boolean {
  return slackSigningSecret() !== null;
}
