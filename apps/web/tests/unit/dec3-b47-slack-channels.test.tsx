// Dec 3 batch 47 (note 16, outbound): the drain keeps a channel post's ts (the task's thread), the
// project channel card's states, and the Slack calls the app makes for it.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { sentSummary } from "@/lib/integrations";
import { ProjectSlackChannelSetting } from "@/components/project/slack-channel-setting";
import { NO_SLACK, type SlackSettings } from "@alhc/core/slack";
import type { ProjectSlackChannel } from "@alhc/core/slack-channels";

const WEB_API = "https://slack.com/api/chat.postMessage";
const PROJECT = "11111111-1111-4111-8111-111111111111";

test("a Slack Web API post keeps its channel and ts; other answers keep only the summary", () => {
  const body = JSON.stringify({ ok: true, channel: "C0B47AAAA", ts: "1764700000.000100", message: { text: "x".repeat(900) } });
  const summary = sentSummary({ channel: "slack", target_url: WEB_API }, 200, body) as Record<string, unknown>;
  assert.deepEqual(summary.slack, { channel: "C0B47AAAA", ts: "1764700000.000100" });
  assert.equal(summary.status, 200);
  assert.equal((summary.body as string).length, 500, "the body is still cut at 500 characters");
  const hook = sentSummary({ channel: "slack", target_url: "https://hooks.slack.com/services/T/B/x" }, 200, "ok") as Record<string, unknown>;
  assert.deepEqual(hook, { status: 200, body: "ok" }, "an incoming webhook has no ts");
  const webhook = sentSummary({ channel: "webhook", target_url: WEB_API }, 200, body) as Record<string, unknown>;
  assert.equal(webhook.slack, undefined, "only Slack rows");
  const refused = sentSummary({ channel: "slack", target_url: WEB_API }, 200, '{"ok":false,"error":"not_in_channel"}') as Record<string, unknown>;
  assert.equal(refused.slack, undefined, "a refused post starts no thread");
});

test("the drain asks again for a thread's next reply", () => {
  const drain = fs.readFileSync("src/lib/integrations.ts", "utf8");
  assert.match(drain, /THREAD_PASSES = 3/);
  assert.match(drain, /if \(row\.slack_thread_key\) threadPosted = true/);
});

test("the Slack calls: fixed host, no redirects, never the token in an error", () => {
  const api = fs.readFileSync("src/lib/slack-api.ts", "utf8");
  for (const method of ["conversations.create", "conversations.join", "conversations.info"]) {
    assert.ok(api.includes(`"${method}"`) || api.includes(`/${method}?`), `${method} is called`);
  }
  const tail = api.slice(api.indexOf("Dec 3 batch 47"));
  assert.ok((tail.match(/redirect: "error"/g) ?? []).length >= 3, "every new request refuses redirects");
  assert.ok(!/console\./.test(tail), "nothing logged");
});

const connected: SlackSettings = {
  ...NO_SLACK,
  connected: true,
  teamName: "Autumn Lake",
  destinations: [
    { id: "d1", kind: "channel", name: "design", isPrivate: false, hint: null, available: true },
    { id: "d2", kind: "webhook", name: "Old hook", isPrivate: false, hint: "hooks.slack.com …abcd", available: true },
  ],
};

const linked: ProjectSlackChannel = {
  channel: { id: "C0B47AAAA", name: "design", isPrivate: false, destinationId: "d1" },
  events: ["task_created", "comment"],
  threaded: true,
  connected: true,
  createdAt: null,
};

test("the card: Slack not connected, choosing a channel, and a connected one", () => {
  const off = renderToStaticMarkup(
    <ProjectSlackChannelSetting projectId={PROJECT} projectName="Spring Launch" projectVisibility="private" slack={NO_SLACK} initial={null} />,
  );
  assert.match(off, /Slack isn’t connected yet/);
  assert.doesNotMatch(off, /Make channel/);

  const choose = renderToStaticMarkup(
    <ProjectSlackChannelSetting projectId={PROJECT} projectName="Spring Launch" projectVisibility="private" slack={connected} initial={null} />,
  );
  assert.match(choose, /Make a new channel/);
  assert.match(choose, /value="spring-launch"/, "the name starts from the project's");
  assert.match(choose, /Use a channel you have/);

  const on = renderToStaticMarkup(
    <ProjectSlackChannelSetting projectId={PROJECT} projectName="Spring Launch" projectVisibility="private" slack={connected} initial={linked} />,
  );
  assert.match(on, /design/);
  assert.match(on, /Stop posting/);
  assert.match(on, /This project is private, but #design is public/, "the public channel warning");
  assert.match(on, /A task is created/);
  assert.equal((on.match(/type="checkbox"[^>]*checked=""/g) ?? []).length, 2, "the chosen kinds are ticked");
  assert.match(on, /role="switch" aria-checked="true" aria-label="One thread per task"/);

  const privateChannel = renderToStaticMarkup(
    <ProjectSlackChannelSetting
      projectId={PROJECT}
      projectName="Spring Launch"
      projectVisibility="private"
      slack={connected}
      initial={{ ...linked, connected: false, channel: { ...linked.channel, isPrivate: true } }}
    />,
  );
  assert.doesNotMatch(privateChannel, /is public/);
  assert.match(privateChannel, /Slack is disconnected/);
});

test("F16: a private channel needs the maker's own Slack link, and the app invites them", () => {
  const choose = renderToStaticMarkup(
    <ProjectSlackChannelSetting projectId={PROJECT} projectName="Spring Launch" projectVisibility="private" slack={connected} initial={null} />,
  );
  assert.match(choose, /<input type="checkbox"[^>]*disabled=""[^>]*\/>Private channel/, "no private channel without a Slack link");
  assert.match(choose, /link your Slack account first/);
  const me = { slackUserId: "U0B47ME", displayName: "Lee", linkedAt: null, broken: null };
  const linkedMe = renderToStaticMarkup(
    <ProjectSlackChannelSetting projectId={PROJECT} projectName="Spring Launch" projectVisibility="private" slack={{ ...connected, me }} initial={null} />,
  );
  assert.doesNotMatch(linkedMe, /<input type="checkbox"[^>]*disabled=""[^>]*\/>Private channel/);
  assert.match(linkedMe, /The app adds you/);

  const action = fs.readFileSync("src/lib/actions/slack-channels.ts", "utf8");
  const create = action.slice(action.indexOf("export async function createProjectSlackChannel"), action.indexOf("export async function linkProjectSlackChannel"));
  assert.ok(create.indexOf("me.slackUserId") < create.indexOf("slackCreateChannel("), "the link is checked before Slack makes anything");
  assert.ok(create.indexOf("slackCreateChannel(") < create.indexOf("slackInviteToChannel("), "then the maker is invited");
  const api = fs.readFileSync("src/lib/slack-api.ts", "utf8");
  assert.match(api, /"conversations\.invite"/);
});

test("F15: a made channel is listed by the service role from Slack's answer; the person's call carries only a destination", () => {
  const action = fs.readFileSync("src/lib/actions/slack-channels.ts", "utf8");
  assert.match(action, /registerProjectSlackChannel\(admin, \{/);
  assert.match(action, /channel: \{ id: made\.id, name: made\.name, isPrivate: made\.is_private \}/, "Slack's own answer");
  assert.doesNotMatch(action, /setProjectSlackChannel\(ctx, projectId, \{\s*channel:/, "never typed channel data");
  const sql = fs.readFileSync("../../supabase/migrations/20261203090000_dec3_b47_slack_channels_a.sql", "utf8");
  const setter = sql.slice(
    sql.indexOf("create or replace function public.set_project_slack_channel("),
    sql.indexOf("create or replace function public.register_project_slack_channel("),
  );
  assert.doesNotMatch(setter, /update public\.slack_destinations/, "the client RPC never changes a shared destination");
  assert.doesNotMatch(setter, /insert into public\.slack_destinations/, "nor adds one");
  assert.match(sql, /grant execute on function public\.register_project_slack_channel\(uuid, uuid, jsonb\) to service_role;/);
});
