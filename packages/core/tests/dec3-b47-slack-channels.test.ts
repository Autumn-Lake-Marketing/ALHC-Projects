// Dec 3 batch 47 (note 16, outbound): a project's own Slack channel — the activity kinds (mirroring the
// migration's CHECKs), parsing project_slack_channel(), channel names, chat.postMessage answers, the public
// channel warning, and the layer's writes.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  SLACK_ACTIVITY_EVENTS,
  SLACK_ACTIVITY_LABELS,
  cleanSlackEvents,
  parseProjectSlackChannel,
  slackChannelExposure,
  slackChannelNameFrom,
  slackChannelNameProblem,
  slackPostedMessage,
} from "@alhc/core/slack-channels";
import { createApiContext, type Db } from "@alhc/core/api/core/context";
import {
  clearProjectSlackChannel,
  registerProjectSlackChannel,
  setProjectSlackChannel,
  updateProjectSlackActivity,
} from "@alhc/core/api/slack-channels/mutations";
import { loadProjectSlackChannel } from "@alhc/core/api/slack-channels/queries";
import { isApiError } from "@alhc/core/api/core/errors";

const MIGRATION = new URL("../../../supabase/migrations/20261203090000_dec3_b47_slack_channels_a.sql", import.meta.url);
const PROJECT = "11111111-1111-4111-8111-111111111111";
const DEST = "22222222-2222-4222-8222-222222222222";

test("the activity kinds mirror every list in the migration", () => {
  const sql = fs.readFileSync(MIGRATION, "utf8");
  const quoted = SLACK_ACTIVITY_EVENTS.map((e) => `'${e}'`).join(", ");
  const lists = sql.match(/'task_created', 'assigned', 'completed', 'comment', 'approval_sent', 'approval_decided', 'due_changed'/g) ?? [];
  assert.ok(lists.length >= 4, `the outbox CHECK, the table CHECK, the setter, and the queue list them (found ${lists.length})`);
  assert.ok(sql.includes(quoted), "same order as the app");
  assert.ok(sql.includes(`'{${SLACK_ACTIVITY_EVENTS.join(",")}}'::text[]`), "the default turns every kind on");
  for (const e of SLACK_ACTIVITY_EVENTS) assert.ok(SLACK_ACTIVITY_LABELS[e], `${e} has a label`);
});

test("cleanSlackEvents keeps known kinds once, in order", () => {
  assert.deepEqual(cleanSlackEvents(["comment", "bogus", "task_created", "comment"]), ["task_created", "comment"]);
  assert.deepEqual(cleanSlackEvents([]), []);
});

test("parseProjectSlackChannel reads the RPC's answer", () => {
  assert.equal(parseProjectSlackChannel(null), null);
  assert.equal(parseProjectSlackChannel({ channel: { id: "C1" } }), null, "a partial channel is nothing");
  const parsed = parseProjectSlackChannel({
    channel: { id: "C0B47AAAA", name: "design", is_private: true, destination_id: DEST },
    events: ["comment", "task_created", "nope"],
    threaded: false,
    connected: false,
    created_at: "2026-12-03T10:00:00Z",
  });
  assert.deepEqual(parsed, {
    channel: { id: "C0B47AAAA", name: "design", isPrivate: true, destinationId: DEST },
    events: ["task_created", "comment"],
    threaded: false,
    connected: false,
    createdAt: "2026-12-03T10:00:00Z",
  });
  const defaults = parseProjectSlackChannel({ channel: { id: "C0B47AAAA", name: "d", destination_id: DEST } });
  assert.equal(defaults?.threaded, true);
  assert.equal(defaults?.connected, true);
});

test("channel names: from a project's name, and what Slack accepts", () => {
  assert.equal(slackChannelNameFrom("Spring Launch (2027)"), "spring-launch-2027");
  assert.equal(slackChannelNameFrom("  Café — Menü  "), "cafe-menu");
  assert.equal(slackChannelNameFrom("!!!"), "");
  assert.equal(slackChannelNameFrom("x".repeat(100)).length, 80);
  assert.equal(slackChannelNameProblem("design-team"), null);
  assert.equal(slackChannelNameProblem("#design_team"), null, "a leading # is fine");
  assert.match(slackChannelNameProblem("") ?? "", /Name the channel/);
  assert.match(slackChannelNameProblem("Design Team") ?? "", /lowercase/);
  assert.match(slackChannelNameProblem("a".repeat(81)) ?? "", /80/);
});

test("slackPostedMessage takes the channel and ts of a successful post only", () => {
  assert.deepEqual(slackPostedMessage('{"ok":true,"channel":"C0B47AAAA","ts":"1764700000.000100","message":{}}'), {
    channel: "C0B47AAAA",
    ts: "1764700000.000100",
  });
  assert.equal(slackPostedMessage('{"ok":false,"error":"not_in_channel"}'), null);
  assert.equal(slackPostedMessage('{"ok":true,"channel":"c-lower","ts":"1.2"}'), null);
  assert.equal(slackPostedMessage('{"ok":true,"channel":"C0B47AAAA","ts":"soon"}'), null);
  assert.equal(slackPostedMessage("ok"), null, "a webhook's plain answer");
});

test("a public channel says who sees the project's activity", () => {
  assert.equal(slackChannelExposure({ visibility: "private" }, { name: "x", isPrivate: true }), null);
  assert.match(slackChannelExposure({ visibility: "private" }, { name: "design", isPrivate: false }) ?? "", /private, but #design is public/);
  assert.match(slackChannelExposure({ visibility: "team" }, { name: "#design", isPrivate: false }) ?? "", /^#design is public/);
});

function fakeDb(answers: Record<string, { data: unknown; error?: unknown }>) {
  const calls: { fn: string; args: unknown }[] = [];
  const db = {
    rpc: (fn: string, args?: unknown) => {
      calls.push({ fn, args });
      const a = answers[fn] ?? { data: null };
      return Promise.resolve({ data: a.data, error: a.error ?? null });
    },
  } as unknown as Db;
  return { db, calls };
}

const ANSWER = { channel: { id: "C0B47AAAA", name: "design", is_private: false, destination_id: DEST }, events: ["comment"], threaded: true };

test("the layer sends what the RPCs expect and checks its input first", async () => {
  const { db, calls } = fakeDb({ set_project_slack_channel: { data: ANSWER }, project_slack_channel: { data: ANSWER } });
  const ctx = createApiContext(db);
  const saved = await setProjectSlackChannel(ctx, PROJECT, { destinationId: DEST });
  assert.equal(saved.channel.name, "design");
  assert.deepEqual(calls[0], {
    fn: "set_project_slack_channel",
    args: { target_project: PROJECT, channel: { destination_id: DEST }, events: null, threaded: null },
  });
  // A channel the app made is listed first by the service role (from Slack's answer), then connected by id.
  const { db: adminDb, calls: adminCalls } = fakeDb({ register_project_slack_channel: { data: DEST } });
  const registered = await registerProjectSlackChannel(createApiContext(adminDb), {
    projectId: PROJECT,
    profileId: DEST,
    channel: { id: "C0B47BBBB", name: "#new-one", isPrivate: true },
  });
  assert.equal(registered, DEST);
  assert.deepEqual(adminCalls[0].args, {
    target_project: PROJECT,
    acting_profile: DEST,
    channel: { id: "C0B47BBBB", name: "new-one", is_private: true },
  });
  // The person's own call never carries a channel id, name, or privacy.
  await setProjectSlackChannel(ctx, PROJECT, { destinationId: DEST });
  assert.deepEqual((calls[1].args as { channel: unknown }).channel, { destination_id: DEST });
  await updateProjectSlackActivity(ctx, PROJECT, { events: ["due_changed", "comment"], threaded: false });
  assert.deepEqual(calls[2].args, { target_project: PROJECT, channel: null, events: ["comment", "due_changed"], threaded: false });
  await clearProjectSlackChannel(ctx, PROJECT);
  assert.equal(calls[3].fn, "clear_project_slack_channel");
  assert.equal((await loadProjectSlackChannel(ctx, PROJECT))?.channel.id, "C0B47AAAA");

  const before = calls.length;
  for (const bad of [
    () => setProjectSlackChannel(ctx, "nope", { destinationId: DEST }),
    () => registerProjectSlackChannel(ctx, { projectId: PROJECT, profileId: DEST, channel: { id: "lowercase", name: "x", isPrivate: false } }),
    () => registerProjectSlackChannel(ctx, { projectId: PROJECT, profileId: DEST, channel: { id: "C0B47BBBB", name: "  ", isPrivate: false } }),
    () => updateProjectSlackActivity(ctx, PROJECT, { events: ["comment", "bogus"] }),
  ]) {
    await assert.rejects(bad(), (e) => isApiError(e) && e.code === "invalid");
  }
  assert.equal(calls.length, before, "nothing reaches the database");
});

test("a refusal comes back as the database's message", async () => {
  const { db } = fakeDb({
    set_project_slack_channel: {
      data: null,
      error: { code: "42501", message: "Only the project's Owners connect a Slack channel" },
    },
  });
  await assert.rejects(
    setProjectSlackChannel(createApiContext(db), PROJECT, { destinationId: DEST }),
    (e) => isApiError(e) && e.code === "forbidden",
  );
});
