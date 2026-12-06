import { SLACK_INBOUND_MAX_BYTES } from "@alhc/core/slack-notify";
import { handleSlackEvent, SLACK_NOT_SET_UP } from "@/lib/slack-inbound";
import { readSlackBody, slackInboundDeps, slackResponse } from "@/lib/slack-inbound-runtime";
import { isSlackSigningConfigured } from "@/lib/slack-verify";

// Dec 3 batch 47 (S10, Avi's note 16): Slack's Event Subscriptions Request URL. url_verification answers the
// challenge; a person's reply in a task's thread (one the app posted) becomes a comment on the task as the
// linked person. Public path: Slack's signature over the raw body is checked before anything is parsed
// (src/lib/slack-inbound.ts); without SLACK_SIGNING_SECRET it answers 503.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(request: Request) {
  if (!isSlackSigningConfigured()) return Response.json(SLACK_NOT_SET_UP, { status: 503 });
  const raw = await readSlackBody(request, SLACK_INBOUND_MAX_BYTES);
  if (raw === null) return Response.json({ ok: false, error: "Too large" }, { status: 413 });
  return slackResponse(await handleSlackEvent(raw, request.headers, await slackInboundDeps()));
}
