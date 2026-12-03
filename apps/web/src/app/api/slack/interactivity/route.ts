import { SLACK_INBOUND_MAX_BYTES } from "@alhc/core/slack-notify";
import { handleSlackInteractivity, SLACK_NOT_SET_UP } from "@/lib/slack-inbound";
import { readSlackBody, slackInboundDeps, slackResponse } from "@/lib/slack-inbound-runtime";
import { isSlackSigningConfigured } from "@/lib/slack-verify";

// Dec 3 batch 47 (S10, Avi's note 16): Slack's Interactivity & Shortcuts Request URL. The "Create task in
// ALHC" message shortcut (callback id alhc_create_task) makes a task in the project connected to that channel
// as the linked person, once per message and person; the answer goes back through the shortcut's
// response_url (only that person sees it). Public path: Slack's signature over the raw form body is checked
// before anything is parsed; without SLACK_SIGNING_SECRET it answers 503.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(request: Request) {
  if (!isSlackSigningConfigured()) return Response.json(SLACK_NOT_SET_UP, { status: 503 });
  const raw = await readSlackBody(request, SLACK_INBOUND_MAX_BYTES);
  if (raw === null) return Response.json({ ok: false, error: "Too large" }, { status: 413 });
  return slackResponse(await handleSlackInteractivity(raw, request.headers, await slackInboundDeps()));
}
