import "server-only";

// Dec 3 batch 47 (S10): the real side effects of the Slack routes (slack-inbound.ts takes them as arguments).
// The service role is used only after Slack's signature checked out, and only through the service-role
// database functions that check who the Slack user is linked to (record_slack_thread_reply,
// create_task_from_slack) and to read the bot token for Slack's own answers.
import { after } from "next/server";
import { getSlackBotToken } from "@alhc/core/api/slack/queries";
import { createTaskFromSlack, recordSlackThreadReply } from "@alhc/core/api/system/mutations";
import { requestOrigin } from "@/lib/origin";
import { slackPermalink, slackPostEphemeral, slackRespond } from "@/lib/slack-api";
import type { SlackInboundDeps, SlackInboundResult } from "@/lib/slack-inbound";
import { slackSigningSecret } from "@/lib/slack-verify";
import { adminContext } from "@/lib/server/context";

export async function slackInboundDeps(): Promise<SlackInboundDeps> {
  const ctx = adminContext();
  const token = async () => (ctx ? getSlackBotToken(ctx).catch(() => null) : null);
  return {
    secret: slackSigningSecret(),
    writable: ctx !== null,
    origin: await requestOrigin(),
    recordReply: (input) => (ctx ? recordSlackThreadReply(ctx, input) : Promise.resolve({ status: "failed" })),
    createTask: (input) => (ctx ? createTaskFromSlack(ctx, input) : Promise.resolve({ status: "failed" })),
    permalink: async (channel, ts) => {
      const bot = await token();
      return bot ? slackPermalink(bot, channel, ts).catch(() => null) : null;
    },
    tellInThread: async (channel, user, thread, text) => {
      const bot = await token();
      if (bot) await slackPostEphemeral(bot, { channel, user, text, thread_ts: thread }).catch(() => undefined);
    },
    respond: (url, text) => slackRespond(url, text).catch(() => undefined),
    later: (work) =>
      after(async () => {
        await work().catch((error: unknown) => {
          console.warn("[slack-inbound] follow-up failed", error instanceof Error ? error.name : "error");
        });
      }),
  };
}

// Reads at most one chunk past the cap, so a huge body (or one sent in chunks with no length) is refused
// without holding it all (review round 3, Grok F5). Decoded the way request.text() does; the signature is
// checked over this text afterwards.
export async function readSlackBody(request: Request, limit: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > limit) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export function slackResponse(result: SlackInboundResult): Response {
  return Response.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
}
