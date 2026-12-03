// Dec 3 batch 47, slice S8a (note 15): personal Slack links and the Slack setup checklist — the pure rules.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import {
  NO_SLACK,
  SLACK_LINK_SCOPES,
  SLACK_REQUIRED_SCOPES,
  cleanSlackLinkCode,
  missingSlackScopes,
  parseNeededScopes,
  parseSlackLinkConfirmation,
  parseSlackScopes,
  parseSlackSettings,
  slackAppManifest,
  slackEmailProblem,
  slackLinkBrokenMessage,
  slackLinkCodeMessage,
  slackLinkCodeProblem,
  slackLinkStatusMessage,
  slackManifestUrl,
  slackSetupChecklist,
} from "../src/slack";

test("scopes: Slack's x-oauth-scopes header and missing_scope's needed", () => {
  assert.deepEqual(parseSlackScopes("chat:write, channels:read,chat:write,,<x>"), ["channels:read", "chat:write"]);
  assert.equal(parseSlackScopes(null), null);
  assert.deepEqual(parseSlackScopes(""), []);
  assert.deepEqual(parseNeededScopes("users:read.email"), ["users:read.email"]);
  assert.deepEqual(parseNeededScopes("users:read,users:read.email"), ["users:read", "users:read.email"]);
  assert.deepEqual(parseNeededScopes(undefined), []);
});

test("missingSlackScopes: required order, plus what Slack reported", () => {
  assert.deepEqual(missingSlackScopes([...SLACK_REQUIRED_SCOPES]), []);
  assert.deepEqual(missingSlackScopes(["chat:write", "chat:write.public", "channels:read", "groups:read"]).slice(0, 2), [
    "users:read",
    "users:read.email",
  ]);
  assert.deepEqual(missingSlackScopes([...SLACK_REQUIRED_SCOPES], ["im:history"]), ["im:history"]);
  assert.deepEqual(missingSlackScopes(null, null, SLACK_LINK_SCOPES), [...SLACK_LINK_SCOPES]);
  for (const s of SLACK_LINK_SCOPES) assert.ok((SLACK_REQUIRED_SCOPES as readonly string[]).includes(s), s);
});

test("manifest: every scope; the shortcut and interactivity only with the app's address; events only when ready", () => {
  const plain = slackAppManifest();
  assert.deepEqual(plain.oauth_config.scopes.bot, [...SLACK_REQUIRED_SCOPES]);
  assert.equal((plain.features as Record<string, unknown>).shortcuts, undefined);
  assert.equal((plain.settings as Record<string, unknown>).interactivity, undefined);
  assert.deepEqual((plain.features as Record<string, { messages_tab_enabled?: boolean }>).app_home.messages_tab_enabled, true);

  const withOrigin = slackAppManifest(undefined, { origin: "https://app.example.com/" });
  const shortcuts = (withOrigin.features as { shortcuts: { callback_id: string; type: string }[] }).shortcuts;
  assert.equal(shortcuts[0].callback_id, "alhc_create_task");
  assert.equal(shortcuts[0].type, "message");
  assert.deepEqual((withOrigin.settings as Record<string, unknown>).interactivity, {
    is_enabled: true,
    request_url: "https://app.example.com/api/slack/interactivity",
  });
  assert.equal((withOrigin.settings as Record<string, unknown>).event_subscriptions, undefined);

  const ready = slackAppManifest("ALHC", { origin: "https://app.example.com", events: true });
  assert.deepEqual((ready.settings as { event_subscriptions: unknown }).event_subscriptions, {
    request_url: "https://app.example.com/api/slack/events",
    bot_events: ["message.channels", "message.groups"],
  });
  const url = slackManifestUrl(undefined, { origin: "https://app.example.com" });
  assert.deepEqual(JSON.parse(decodeURIComponent(url.split("manifest_json=")[1])).oauth_config.scopes.bot, [...SLACK_REQUIRED_SCOPES]);
});

test("slack_settings: my link and the admin facts", () => {
  const s = parseSlackSettings({
    connected: true,
    team_name: "Autumn Lake",
    destinations: [],
    me: { slack_user_id: "U0LEE", display_name: "Lee", linked_at: "2026-12-03T10:00:00Z", broken: null },
    linked_people: 3,
    granted_scopes: ["chat:write", 7],
    missing_scopes: null,
    last_event_at: null,
    connection_broken: null,
  });
  assert.deepEqual(s.me, { slackUserId: "U0LEE", displayName: "Lee", linkedAt: "2026-12-03T10:00:00Z", broken: null });
  assert.equal(s.linkedPeople, 3);
  assert.deepEqual(s.grantedScopes, ["chat:write"]);
  assert.equal(s.missingScopes, null);
  assert.equal(parseSlackSettings({ connected: true, me: null }).me, null);
  assert.equal(parseSlackSettings({ connected: true, me: { display_name: "x" } }).me, null);
  assert.equal(NO_SLACK.me, null);
});

test("link codes: digits only, six of them; the DM says only the code", () => {
  assert.equal(cleanSlackLinkCode(" 12-34 56 7"), "123456");
  assert.equal(slackLinkCodeProblem("12345"), "Enter the 6-digit code from Slack.");
  assert.equal(slackLinkCodeProblem("123456"), null);
  assert.match(slackLinkCodeMessage("042917"), /042917/);
  assert.match(slackLinkCodeMessage("042917"), /15 minutes/);
  assert.equal(slackEmailProblem(" lee@example.com "), null);
  assert.match(slackEmailProblem("") ?? "", /email you use in Slack/);
  assert.match(slackEmailProblem("lee") ?? "", /isn’t an email/);
});

test("confirm_slack_link's answers", () => {
  const linked = parseSlackLinkConfirmation({ status: "linked", slack_user_id: "U1", display_name: "Lee", linked_at: "t" });
  assert.deepEqual(linked.link, { slackUserId: "U1", displayName: "Lee", linkedAt: "t", broken: null });
  const wrong = parseSlackLinkConfirmation({ status: "wrong_code", tries_left: 1 });
  assert.equal(wrong.link, null);
  assert.deepEqual(slackLinkStatusMessage(wrong), { message: "That code isn’t right. 1 try left.", restart: false });
  assert.match(slackLinkStatusMessage({ status: "wrong_code", triesLeft: 3 }).message, /3 tries left/);
  for (const status of ["too_many", "expired", "no_request", "not_connected", "taken"] as const) {
    assert.equal(slackLinkStatusMessage({ status, triesLeft: null }).restart, true, status);
  }
  assert.equal(parseSlackLinkConfirmation({ status: "weird" }).status, "no_request");
  assert.equal(parseSlackLinkConfirmation(null).status, "no_request");
});

test("broken links in plain words", () => {
  assert.equal(slackLinkBrokenMessage(null), null);
  assert.match(slackLinkBrokenMessage("other_workspace") ?? "", /another Slack workspace/);
  assert.match(slackLinkBrokenMessage("user_disabled") ?? "", /deactivated/);
  assert.match(slackLinkBrokenMessage("something_new") ?? "", /something_new/);
});

test("the Slack setup checklist", () => {
  const base = {
    connected: false,
    teamName: null,
    grantedScopes: null,
    missingScopes: null,
    linkedPeople: null,
    lastEventAt: null,
    connectionBroken: null,
  };
  const off = slackSetupChecklist(base, { signingSecretSet: false, origin: null });
  assert.deepEqual(
    off.map((i) => [i.key, i.state]),
    [
      ["connected", "todo"],
      ["scopes", "todo"],
      ["signing_secret", "todo"],
      ["people", "info"],
    ],
  );
  assert.match(off[2].detail, /SLACK_SIGNING_SECRET/);

  const unchecked = slackSetupChecklist({ ...base, connected: true, teamName: "AL" }, { signingSecretSet: true, origin: "https://x.test" });
  assert.equal(unchecked.find((i) => i.key === "scopes")?.state, "unknown");
  assert.equal(unchecked.find((i) => i.key === "signing_secret")?.state, "done");
  assert.deepEqual(
    unchecked.find((i) => i.key === "request_urls")?.urls?.map((u) => u.url),
    ["https://x.test/api/slack/interactivity", "https://x.test/api/slack/events"],
  );

  const old = slackSetupChecklist(
    { ...base, connected: true, grantedScopes: ["chat:write", "channels:read"], linkedPeople: 1 },
    { signingSecretSet: true, origin: null },
  );
  const scopes = old.find((i) => i.key === "scopes");
  assert.equal(scopes?.state, "todo");
  assert.ok(scopes?.missing?.includes("users:read.email"));
  assert.match(old.find((i) => i.key === "people")?.detail ?? "", /1 person has/);

  const all = slackSetupChecklist({ ...base, connected: true, grantedScopes: [...SLACK_REQUIRED_SCOPES] }, { signingSecretSet: true, origin: null });
  assert.equal(all.find((i) => i.key === "scopes")?.state, "done");
  const reported = slackSetupChecklist(
    { ...base, connected: true, grantedScopes: [...SLACK_REQUIRED_SCOPES], missingScopes: ["im:history"] },
    { signingSecretSet: true, origin: null },
  );
  assert.deepEqual(reported.find((i) => i.key === "scopes")?.missing, ["im:history"]);
  const broken = slackSetupChecklist({ ...base, connected: true, connectionBroken: "token_revoked" }, { signingSecretSet: true, origin: null });
  assert.equal(broken[0].state, "todo");
});

test("the migration's limits match the app's", () => {
  const sql = fs.readFileSync(new URL("../../../supabase/migrations/20261203080000_dec3_b47_slack_link_a.sql", import.meta.url), "utf8");
  assert.match(sql, /interval '15 minutes'/);
  assert.match(sql, /attempts between 0 and 5/);
  assert.match(sql, /recent >= 5/);
  assert.match(sql, /'\^\[0-9\]\{6\}\$'/);
  assert.doesNotMatch(sql, /\b(drop|delete)\b/i);
});
