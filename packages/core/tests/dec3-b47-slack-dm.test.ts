// Dec 3 batch 47 (S10): Slack DMs and the inbound Slack rules (@alhc/core/slack-notify).
import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "../src/api/core/errors";
import { resolveNotificationSettings, SLACK_DEFAULT_ON } from "../src/notifications";
import {
  parseSlackDmRow,
  slackDmFailure,
  slackDmTokenReadStop,
  slackDmLinks,
  slackDmMessage,
  slackDmVerb,
  slackEventAction,
  slackPlainText,
  slackReplyText,
  slackShortcutAction,
  slackTaskNotes,
  slackTaskTitle,
} from "../src/slack-notify";

test("Slack is on by default only for what a person acts on", () => {
  const none = resolveNotificationSettings([], true);
  for (const kind of ["assigned", "mention", "approval_request", "comment"] as const) {
    assert.equal(none[kind].slack, true, kind);
  }
  assert.equal(none.completed.slack, false);
  assert.equal(none.field_change.slack, false);
  assert.ok(SLACK_DEFAULT_ON.includes("reminder"), "reminders too, once they exist");
  const off = resolveNotificationSettings([], true, [{ kind: "assigned", channel: "slack", enabled: false }]);
  assert.equal(off.assigned.slack, false, "a person's own switch wins");
});

test("claimed rows are parsed; junk is dropped", () => {
  assert.equal(parseSlackDmRow(null), null);
  assert.equal(parseSlackDmRow({ id: "x" }), null);
  const row = parseSlackDmRow({
    id: "d1",
    profile_id: "p1",
    slack_user_id: "U1",
    category: "assigned",
    task_id: "t1",
    project_id: "pr1",
    payload: { title: "Flyer" },
    attempts: 2,
  });
  assert.deepEqual(row, {
    id: "d1",
    profileId: "p1",
    slackUserId: "U1",
    category: "assigned",
    taskId: "t1",
    projectId: "pr1",
    payload: { title: "Flyer" },
    attempts: 2,
  });
});

test("the DM: one line of text, escaped values, the four buttons", () => {
  const payload = {
    actor_name: "Dana <script>",
    title: "Flyer & poster",
    item_kind: "assigned",
    path: "/projects/p1?task=t1",
    group_label: "Spring launch",
    detail: "Use the <new> logo",
  };
  const links = slackDmLinks("https://app.example/", payload, {
    task: "https://app.example/notifications/mute?t=abc&s=task",
    project: "https://app.example/notifications/mute?t=abc&s=project",
  });
  assert.equal(links.open, "https://app.example/projects/p1?task=t1");
  assert.equal(links.settings, "https://app.example/?settings=notifications");
  const message = slackDmMessage(payload, links);
  assert.equal(message.text, "Dana <script> assigned you “Flyer & poster” · Spring launch");
  const json = JSON.stringify(message.blocks);
  assert.ok(json.includes("Dana &lt;script&gt;"), "names are escaped in mrkdwn");
  assert.ok(json.includes("&gt;Use the &lt;new&gt; logo") || json.includes(">Use the &lt;new&gt; logo"), "detail quoted, escaped");
  const actions = message.blocks.find((b) => b.type === "actions") as { elements: { text: { text: string }; url: string }[] };
  assert.deepEqual(
    actions.elements.map((e) => e.text.text),
    ["Open task", "Mute this task", "Mute this project", "Notification settings"],
  );
  assert.ok(actions.elements.every((e) => e.url.startsWith("https://")), "plain URL buttons");
});

test("an unsafe path never becomes a link; without mute links only settings stays", () => {
  const links = slackDmLinks("https://app.example", { path: "//evil.example/x" }, null);
  assert.equal(links.open, null);
  const message = slackDmMessage({ title: "T", item_kind: "mention" }, links);
  const actions = message.blocks.find((b) => b.type === "actions") as { elements: unknown[] };
  assert.equal(actions.elements.length, 1);
});

test("verbs follow the Inbox's wording", () => {
  assert.equal(slackDmVerb({ item_kind: "mention" }), "mentioned you on");
  assert.equal(slackDmVerb({ item_kind: "approval_requested", event: "approver_added" }), "made you an approver of");
  assert.equal(slackDmVerb({ item_kind: "approval_requested" }), "asked you to approve");
  assert.equal(slackDmVerb({ item_kind: "approval_requested", reminder: true }), "Reminder:");
  assert.equal(slackDmMessage({ title: "Logo", item_kind: "approval_requested", reminder: true }, slackDmLinks("https://a.b", {}, null)).text,
    "Reminder: “Logo”");
});

test("Slack errors map to what happens next", () => {
  assert.equal(slackDmFailure("user_disabled"), "gone");
  assert.equal(slackDmFailure("cannot_dm_bot"), "gone");
  assert.equal(slackDmFailure("missing_scope"), "scope");
  assert.equal(slackDmFailure("invalid_auth"), "auth");
  assert.equal(slackDmFailure("token_revoked"), "auth");
  assert.equal(slackDmFailure("ratelimited"), "retry");
  assert.equal(slackDmFailure("http_503"), "retry");
  assert.equal(slackDmFailure("timeout"), "retry");
  assert.equal(slackDmFailure("msg_too_long"), "error");
  // Review F18: a failed token read is retried; only "Slack isn't connected" is final.
  assert.deepEqual(slackDmTokenReadStop(new ApiError("failed", "db down")), { outcome: "retry", errorCode: "token_unavailable" });
  assert.deepEqual(slackDmTokenReadStop(new TypeError("fetch failed")), { outcome: "retry", errorCode: "token_unavailable" });
  assert.deepEqual(slackDmTokenReadStop(new ApiError("not_found", "Connect Slack first")), {
    outcome: "error",
    errorCode: "not_connected",
  });
});

const reply = (event: Record<string, unknown>) => ({
  type: "event_callback",
  team_id: "T1",
  event_id: "Ev1",
  event: { type: "message", channel: "C0B69CHAN", user: "U1", text: "On it", ts: "2.000", thread_ts: "1.000", ...event },
});

test("events: url_verification, thread replies, and everything else ignored", () => {
  assert.deepEqual(slackEventAction({ type: "url_verification", challenge: "abc" }), { kind: "challenge", challenge: "abc" });
  assert.deepEqual(slackEventAction(reply({})), {
    kind: "reply",
    eventId: "Ev1",
    team: "T1",
    channel: "C0B69CHAN",
    thread: "1.000",
    ts: "2.000",
    user: "U1",
    text: "On it",
  });
  assert.equal(slackEventAction(reply({ subtype: "message_changed" })).kind, "ignore", "edits");
  assert.equal(slackEventAction(reply({ subtype: "message_deleted" })).kind, "ignore", "removals");
  // Review F19: "Also send to #channel" is still a thread reply.
  assert.deepEqual(slackEventAction(reply({ subtype: "thread_broadcast", text: "Done, see above" })), {
    kind: "reply",
    eventId: "Ev1",
    team: "T1",
    channel: "C0B69CHAN",
    thread: "1.000",
    ts: "2.000",
    user: "U1",
    text: "Done, see above",
  });
  assert.equal(slackEventAction(reply({ subtype: "thread_broadcast", bot_id: "B1" })).kind, "ignore", "the bot's own broadcast");
  assert.equal(slackEventAction(reply({ bot_id: "B1" })).kind, "ignore", "the bot's own messages");
  assert.equal(slackEventAction(reply({ thread_ts: undefined })).kind, "ignore", "not in a thread");
  assert.equal(slackEventAction(reply({ thread_ts: "2.000" })).kind, "ignore", "the thread's first message");
  assert.equal(slackEventAction(reply({ text: "  " })).kind, "ignore", "empty");
  assert.equal(slackEventAction({ type: "event_callback", event: { type: "app_mention" }, team_id: "T", event_id: "E" }).kind, "ignore");
  assert.equal(slackEventAction("nope").kind, "ignore");
});

test("the message shortcut: its callback only; Slack's hooks host only", () => {
  const payload = {
    type: "message_action",
    callback_id: "alhc_create_task",
    team: { id: "T1" },
    user: { id: "U1" },
    channel: { id: "C0B69CHAN" },
    message: { ts: "3.000", text: "Print the banner\nby Friday" },
    response_url: "https://hooks.slack.com/actions/T1/1/abc",
  };
  const action = slackShortcutAction(payload);
  assert.equal(action.kind, "create_task");
  if (action.kind === "create_task") {
    assert.equal(action.messageTs, "3.000");
    assert.equal(action.responseUrl, "https://hooks.slack.com/actions/T1/1/abc");
  }
  const evil = slackShortcutAction({ ...payload, response_url: "https://evil.example/x" });
  assert.equal(evil.kind === "create_task" && evil.responseUrl, null);
  assert.equal(slackShortcutAction({ ...payload, callback_id: "other" }).kind, "ignore");
  assert.equal(slackShortcutAction({ ...payload, type: "block_actions" }).kind, "ignore");
});

test("Slack text becomes a task name and notes", () => {
  assert.equal(slackPlainText("Hi <@U1|dana>, see <https://x.example|the doc> &amp; <#C1|design>"), "Hi @dana, see the doc & #design");
  assert.equal(
    slackReplyText("Hi <@U1|dana>, see <https://x.example|the doc> &amp; <#C1|design> <mailto:a@b.example>"),
    "Hi <@U1|dana>, see the doc &amp; #design mailto:a@b.example",
    "replies keep <@U…> and entities for record_slack_thread_reply",
  );
  assert.equal(slackTaskTitle("\n  Print the   banner  \nby Friday"), "Print the banner");
  assert.equal(slackTaskTitle(""), "Task from Slack");
  assert.equal(slackTaskTitle("x".repeat(300)).length, 200);
  assert.equal(slackTaskNotes("Body", "https://s.example/p1"), "Body\n\nFrom Slack: https://s.example/p1");
});
