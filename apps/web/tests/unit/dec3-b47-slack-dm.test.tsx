// Dec 3 batch 47 (S10): the Slack routes' handlers (signature first, disabled without the secret,
// url_verification, create-task and reply idempotency as the database answers it), and the Settings wiring.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { SlackInboundAnswer } from "@alhc/core/api/system/mutations";
import { handleSlackEvent, handleSlackInteractivity, type SlackInboundDeps } from "@/lib/slack-inbound";
import { slackSignature } from "@/lib/slack-verify";
import { NotificationMatrix } from "@/components/settings/notification-settings";
import { slackLinkWorks } from "@/components/settings/slack-link";
import { resolveNotificationSettings } from "@alhc/core/notifications";

const SECRET = "8f742231b10e8888abcd99yyyzzz85a5";
const NOW = 1_800_000_000;

function headers(raw: string, opts: { secret?: string; at?: number; signature?: string } = {}) {
  const at = String(opts.at ?? NOW);
  return new Headers({
    "x-slack-request-timestamp": at,
    "x-slack-signature": opts.signature ?? slackSignature(opts.secret ?? SECRET, at, raw),
  });
}

// A tiny stand-in for the database: one task per (team, channel, message, user), one comment per event id.
function fakeDeps(overrides: Partial<SlackInboundDeps> = {}) {
  const tasks = new Map<string, string>();
  const replies = new Map<string, string>();
  const said: string[] = [];
  const pending: (() => Promise<void>)[] = [];
  const deps: SlackInboundDeps = {
    secret: SECRET,
    writable: true,
    nowSeconds: NOW,
    origin: "https://app.example",
    recordReply: async (input): Promise<SlackInboundAnswer> => {
      if (input.user === "UNLINKED") return { status: "not_linked" };
      const seen = replies.get(input.eventId);
      if (seen) return { status: "duplicate", comment_id: seen, task_id: "t1" };
      const id = `c${replies.size + 1}`;
      replies.set(input.eventId, id);
      return { status: "posted", comment_id: id, task_id: "t1" };
    },
    createTask: async (input): Promise<SlackInboundAnswer> => {
      if (input.user === "UNLINKED") return { status: "not_linked" };
      const key = `${input.team}:${input.channel}:${input.messageTs}:${input.user}`;
      const seen = tasks.get(key);
      if (seen) return { status: "duplicate", task_id: seen, project_id: "p1" };
      const id = `t${tasks.size + 1}`;
      tasks.set(key, id);
      return { status: "created", task_id: id, project_id: "p1" };
    },
    permalink: async () => "https://acme.slack.com/archives/C0B69CHAN/p3000",
    tellInThread: async (_c, _u, _t, text) => {
      said.push(text);
    },
    respond: async (_url, text) => {
      said.push(text);
    },
    later: (work) => {
      pending.push(work);
    },
    ...overrides,
  };
  const flush = async () => {
    while (pending.length) await pending.shift()!();
  };
  return { deps, tasks, replies, said, flush };
}

const replyBody = (eventId = "Ev1", user = "U1") =>
  JSON.stringify({
    type: "event_callback",
    team_id: "T1",
    event_id: eventId,
    event: { type: "message", channel: "C0B69CHAN", user, text: "On it", ts: "2.000", thread_ts: "1.000" },
  });

test("without SLACK_SIGNING_SECRET both routes say Slack isn't set up", async () => {
  const { deps } = fakeDeps({ secret: null });
  const raw = replyBody();
  const event = await handleSlackEvent(raw, headers(raw), deps);
  assert.equal(event.status, 503);
  assert.deepEqual(event.body, { ok: false, error: "Slack events aren't set up" });
  const interactivity = await handleSlackInteractivity("payload=%7B%7D", headers("payload=%7B%7D"), deps);
  assert.equal(interactivity.status, 503);
});

test("a bad, stale, or missing signature is refused before anything is parsed", async () => {
  const { deps, replies } = fakeDeps();
  const raw = replyBody();
  assert.equal((await handleSlackEvent(raw, headers(raw, { secret: "wrong-secret" }), deps)).status, 401);
  assert.equal((await handleSlackEvent(raw, headers(raw, { at: NOW - 301 }), deps)).status, 401, "older than 5 minutes");
  assert.equal((await handleSlackEvent(raw, new Headers(), deps)).status, 401, "no headers");
  const tampered = raw.replace("On it", "Hacked");
  assert.equal((await handleSlackEvent(tampered, headers(raw), deps)).status, 401, "the body changed after signing");
  assert.equal((await handleSlackEvent("not json", headers("x"), deps)).status, 401, "garbage with a wrong signature");
  assert.equal(replies.size, 0, "nothing was written");
  assert.equal((await handleSlackEvent(raw, headers(raw), deps)).status, 200, "a good signature passes");
});

test("too large bodies are refused", async () => {
  const { deps } = fakeDeps();
  const raw = "x".repeat(256 * 1024 + 1);
  assert.equal((await handleSlackEvent(raw, headers(raw), deps)).status, 413);
});

test("url_verification answers the challenge", async () => {
  const { deps } = fakeDeps();
  const raw = JSON.stringify({ type: "url_verification", challenge: "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P", token: "x" });
  const result = await handleSlackEvent(raw, headers(raw), deps);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { challenge: "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P" });
});

test("a thread reply becomes one comment, however often Slack retries", async () => {
  const { deps, replies, said, flush } = fakeDeps();
  const raw = replyBody("Ev7");
  assert.equal((await handleSlackEvent(raw, headers(raw), deps)).status, 200);
  assert.equal((await handleSlackEvent(raw, headers(raw), deps)).status, 200, "the retry is answered the same");
  assert.equal(replies.size, 1, "one comment");
  await flush();
  assert.equal(said.length, 0, "nothing to tell a linked person");
});

test("a thread reply's links and channels read as text; <@U…> mentions are left for the database", async () => {
  const texts: string[] = [];
  const { deps } = fakeDeps({
    recordReply: async (input): Promise<SlackInboundAnswer> => {
      texts.push(input.text);
      return { status: "posted", comment_id: "c1", task_id: "t1" };
    },
  });
  const raw = JSON.stringify({
    type: "event_callback",
    team_id: "T1",
    event_id: "EvLinks",
    event: {
      type: "message",
      channel: "C0B69CHAN",
      user: "U1",
      text: "<@U0B69EDIT> see <https://x.example/a?b=1&amp;c=2|the doc> in <#C123ABC|general>, <https://y.example> &amp; <!here>",
      ts: "2.000",
      thread_ts: "1.000",
    },
  });
  assert.equal((await handleSlackEvent(raw, headers(raw), deps)).status, 200);
  assert.deepEqual(texts, ["<@U0B69EDIT> see the doc in #general, https://y.example &amp; @here"]);
});

test("an unlinked person's reply isn't added, and only they are told why", async () => {
  const { deps, replies, said, flush } = fakeDeps();
  const raw = replyBody("Ev8", "UNLINKED");
  assert.equal((await handleSlackEvent(raw, headers(raw), deps)).status, 200);
  await flush();
  assert.equal(replies.size, 0);
  assert.equal(said.length, 1);
  assert.match(said[0]!, /wasn’t added|wasn't added/);
  assert.match(said[0]!, /\/\?settings=notifications/);
});

test("bot messages and edits are acknowledged and ignored", async () => {
  const { deps, replies } = fakeDeps();
  const raw = JSON.stringify({
    type: "event_callback",
    team_id: "T1",
    event_id: "Ev9",
    event: { type: "message", subtype: "bot_message", bot_id: "B1", channel: "C0B69CHAN", text: "x", ts: "2.000", thread_ts: "1.000" },
  });
  const result = await handleSlackEvent(raw, headers(raw), deps);
  assert.equal(result.status, 200);
  assert.equal(replies.size, 0);
});

const shortcut = (user = "U1") =>
  `payload=${encodeURIComponent(
    JSON.stringify({
      type: "message_action",
      callback_id: "alhc_create_task",
      trigger_id: `trig-${Math.random()}`,
      team: { id: "T1" },
      user: { id: user },
      channel: { id: "C0B69CHAN" },
      message: { ts: "3.000", text: "Print the banner\nfor Friday" },
      response_url: "https://hooks.slack.com/actions/T1/1/abc",
    }),
  )}`;

test("the shortcut makes one task per message and person", async () => {
  const { deps, tasks, said, flush } = fakeDeps();
  const first = shortcut();
  assert.equal((await handleSlackInteractivity(first, headers(first), deps)).status, 200);
  await flush();
  const second = shortcut();
  assert.equal((await handleSlackInteractivity(second, headers(second), deps)).status, 200, "again, with a new trigger id");
  await flush();
  assert.equal(tasks.size, 1, "still one task");
  assert.match(said[0]!, /Task created in ALHC Projects: https:\/\/app\.example\/projects\/p1\?task=t1/);
  assert.match(said[1]!, /already made a task/);
});

test("F20: the shortcut answers Slack at once; the permalink and the task come after", async () => {
  let asked = 0;
  const { deps, tasks, said, flush } = fakeDeps({
    permalink: async () => {
      asked += 1;
      return null;
    },
  });
  const raw = shortcut();
  const answer = await handleSlackInteractivity(raw, headers(raw), deps);
  assert.equal(answer.status, 200);
  assert.equal(asked, 0, "Slack isn't asked before the answer");
  assert.equal(tasks.size, 0, "nor is the task made");
  await flush();
  assert.equal(asked, 1);
  assert.equal(tasks.size, 1);
  assert.match(said[0]!, /Task created/);

  const broken = fakeDeps({
    createTask: async () => {
      throw new Error("db down");
    },
  });
  const again = shortcut();
  assert.equal((await handleSlackInteractivity(again, headers(again), broken.deps)).status, 200);
  await broken.flush();
  assert.match(broken.said[0]!, /Something went wrong/, "a failure after the answer still tells the person");
});

test("F18: the DM drain retries after a failed token read and answers the rest of a run with Slack's own refusal", () => {
  const src = fs.readFileSync("src/lib/slack-dm.ts", "utf8");
  assert.doesNotMatch(src, /getSlackBotToken\(ctx\)\.catch\(\(\) => null\)/, "a read error isn't 'not connected'");
  assert.match(src, /stop = slackDmTokenReadStop\(error\)/);
  assert.match(src, /if \(kind === "auth" \|\| kind === "scope"\) stop = \{ outcome: kind, errorCode: code, neededScopes \}/);
  assert.doesNotMatch(src, /token = null;/);
});

test("the shortcut tells an unlinked person to link first", async () => {
  const { deps, tasks, said, flush } = fakeDeps();
  const raw = shortcut("UNLINKED");
  await handleSlackInteractivity(raw, headers(raw), deps);
  await flush();
  assert.equal(tasks.size, 0);
  assert.match(said[0]!, /Link your Slack account/);
});

test("the shortcut passes the first line as the name and the permalink in the notes", async () => {
  let seen: { title: string; notes: string | null } | null = null;
  const { deps, flush } = fakeDeps({
    createTask: async (input) => {
      seen = input;
      return { status: "created", task_id: "t1", project_id: "p1" };
    },
  });
  const raw = shortcut();
  await handleSlackInteractivity(raw, headers(raw), deps);
  await flush();
  assert.deepEqual(seen, {
    team: "T1",
    user: "U1",
    channel: "C0B69CHAN",
    messageTs: "3.000",
    title: "Print the banner",
    notes: "Print the banner\nfor Friday\n\nFrom Slack: https://acme.slack.com/archives/C0B69CHAN/p3000",
  });
});

test("Settings shows the Slack column only with a working link", () => {
  assert.equal(slackLinkWorks(null), false);
  const base = { connected: true, me: { slackUserId: "U1", displayName: "eli", linkedAt: null, broken: null } };
  assert.equal(slackLinkWorks(base as never), true);
  assert.equal(slackLinkWorks({ ...base, me: { ...base.me, broken: "user_disabled" } } as never), false);
  assert.equal(slackLinkWorks({ ...base, connected: false } as never), false);
  const settings = resolveNotificationSettings([], true);
  const withSlack = renderToStaticMarkup(
    <NotificationMatrix email="e@example.com" settings={settings} onCommentEmailChange={() => {}} sending slackLinked mutes={[]} />,
  );
  assert.match(withSlack, /Slack/);
  const panel = fs.readFileSync(new URL("../../src/components/settings/settings-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /<SlackLinkSection onLinkedChange=\{setSlackLinked\} \/>/);
  assert.match(panel, /slackLinked=\{slackLinked\}/);
});

test("the proxy lets Slack's requests through; the routes verify before parsing", () => {
  const proxy = fs.readFileSync(new URL("../../src/lib/supabase/proxy.ts", import.meta.url), "utf8");
  assert.match(proxy, /"\/api\/slack"/);
  for (const route of ["events", "interactivity"]) {
    const source = fs.readFileSync(new URL(`../../src/app/api/slack/${route}/route.ts`, import.meta.url), "utf8");
    assert.match(source, /isSlackSigningConfigured\(\)/);
    assert.doesNotMatch(source, /JSON\.parse|console\./, "parsing and logging live behind the signature check");
  }
});
