import "server-only";

// Dec 3 batch 47 (S10, Avi's note 16): the two requests Slack sends the app — Event Subscriptions
// (/api/slack/events: replies in a task's thread become comments) and Interactivity (/api/slack/interactivity:
// the "Create task in ALHC" message shortcut). Both are public paths, so nothing is trusted until Slack's
// v0 signature over the raw body checks out (verifySlackRequest: 5-minute window, constant-time compare);
// without SLACK_SIGNING_SECRET both answer 503 "Slack events aren't set up". Every write goes through a
// service-role database function that checks who the Slack user is linked to and what they may do there
// (record_slack_thread_reply, create_task_from_slack). Logs never carry a token, a signature, or a body.
// The handlers take their side effects as arguments, so the unit tests run them without Slack or a database.
import {
  SLACK_INBOUND_MAX_BYTES,
  slackEventAction,
  slackInboundReply,
  slackReplyText,
  slackShortcutAction,
  slackTaskNotes,
  slackTaskTitle,
} from "@alhc/core/slack-notify";
import type { SlackInboundAnswer } from "@alhc/core/api/system/mutations";
import { verifySlackRequest } from "@/lib/slack-verify";

export const SLACK_NOT_SET_UP = { ok: false, error: "Slack events aren't set up" } as const;

export type SlackInboundDeps = {
  // SLACK_SIGNING_SECRET, or null while it isn't set.
  secret: string | null;
  // The service role is there (the writes need it).
  writable: boolean;
  nowSeconds?: number;
  origin: string;
  recordReply: (input: {
    eventId: string;
    team: string;
    channel: string;
    thread: string;
    ts: string;
    user: string;
    text: string;
  }) => Promise<SlackInboundAnswer>;
  createTask: (input: {
    team: string;
    user: string;
    channel: string;
    messageTs: string;
    title: string;
    notes: string | null;
  }) => Promise<SlackInboundAnswer>;
  permalink: (channel: string, ts: string) => Promise<string | null>;
  // Only the Slack user sees these.
  tellInThread: (channel: string, user: string, thread: string, text: string) => Promise<void>;
  respond: (responseUrl: string, text: string) => Promise<void>;
  // Work after the answer (Slack wants one within 3 seconds).
  later: (work: () => Promise<void>) => void;
};

export type SlackInboundResult = { status: number; body: Record<string, unknown> };

const json = (status: number, body: Record<string, unknown>): SlackInboundResult => ({ status, body });

// Size and signature first; nothing is parsed before they pass.
function checkRequest(raw: string, headers: Headers, deps: SlackInboundDeps): SlackInboundResult | null {
  if (!deps.secret) return json(503, { ...SLACK_NOT_SET_UP });
  if (Buffer.byteLength(raw, "utf8") > SLACK_INBOUND_MAX_BYTES) return json(413, { ok: false, error: "Too large" });
  const verified = verifySlackRequest(
    deps.secret,
    { timestamp: headers.get("x-slack-request-timestamp"), signature: headers.get("x-slack-signature") },
    raw,
    deps.nowSeconds,
  );
  if (!verified.ok) return json(401, { ok: false, error: "Unauthorized" });
  return null;
}

function taskUrl(origin: string, answer: SlackInboundAnswer): string | null {
  if (!answer.task_id) return null;
  const base = origin.replace(/\/+$/, "");
  return answer.project_id
    ? `${base}/projects/${answer.project_id}?task=${answer.task_id}`
    : `${base}/my-tasks?task=${answer.task_id}`;
}

export async function handleSlackEvent(raw: string, headers: Headers, deps: SlackInboundDeps): Promise<SlackInboundResult> {
  const refused = checkRequest(raw, headers, deps);
  if (refused) return refused;
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(400, { ok: false, error: "Not JSON" });
  }
  const action = slackEventAction(body);
  if (action.kind === "challenge") return json(200, { challenge: action.challenge });
  if (action.kind === "ignore") return json(200, { ok: true });
  if (!deps.writable) return json(503, { ...SLACK_NOT_SET_UP });
  // The write is quick and idempotent on the event id, so a retry (X-Slack-Retry-Num) answers the same.
  // Links and channels read as text in the comment (<https://x|label> → label); <@U…> stays for the database.
  const answer = await deps.recordReply({
    eventId: action.eventId,
    team: action.team,
    channel: action.channel,
    thread: action.thread,
    ts: action.ts,
    user: action.user,
    text: slackReplyText(action.text),
  });
  if (answer.status === "failed") return json(500, { ok: false, error: "Couldn't save the reply" });
  if (answer.status === "not_linked" || answer.status === "no_access") {
    const settings = `${deps.origin.replace(/\/+$/, "")}/?settings=notifications`;
    const text = slackInboundReply(answer.status === "not_linked" ? "reply_not_linked" : "reply_no_access", null, settings);
    deps.later(() => deps.tellInThread(action.channel, action.user, action.thread, text));
  }
  return json(200, { ok: true });
}

export async function handleSlackInteractivity(
  raw: string,
  headers: Headers,
  deps: SlackInboundDeps,
): Promise<SlackInboundResult> {
  const refused = checkRequest(raw, headers, deps);
  if (refused) return refused;
  let payload: unknown;
  try {
    payload = JSON.parse(new URLSearchParams(raw).get("payload") ?? "");
  } catch {
    return json(400, { ok: false, error: "Not a Slack payload" });
  }
  const action = slackShortcutAction(payload);
  if (action.kind === "ignore") return json(200, {});
  if (!deps.writable) return json(503, { ...SLACK_NOT_SET_UP });
  // Slack wants the answer within 3 seconds; asking Slack for the permalink and making the task (with every
  // task trigger) can take longer on a cold start, so both happen after the answer, and the person hears
  // the outcome through the response_url. create_task_from_slack is idempotent per message and person.
  const settings = `${deps.origin.replace(/\/+$/, "")}/?settings=notifications`;
  const url = action.responseUrl;
  deps.later(async () => {
    let text: string;
    try {
      const link = await deps.permalink(action.channel, action.messageTs).catch(() => null);
      const answer = await deps.createTask({
        team: action.team,
        user: action.user,
        channel: action.channel,
        messageTs: action.messageTs,
        title: slackTaskTitle(action.text),
        notes: slackTaskNotes(action.text, link),
      });
      text = slackInboundReply(answer.status, taskUrl(deps.origin, answer), settings);
    } catch {
      text = slackInboundReply("failed", null, settings);
    }
    if (url) await deps.respond(url, text);
  });
  return json(200, {});
}
