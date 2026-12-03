// Dec 3 batch 47, slice S8a (note 15): Slack request signatures, the Slack Web API caller, the "Connect your
// Slack" card, and the Admin console's Slack setup checklist.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import { afterEach, test } from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { ToastProvider } from "@/components/toast";
import { SlackLinkCard, SlackLinkSection } from "@/components/settings/slack-link";
import { SlackSetupChecklist } from "@/components/admin/slack-setup-checklist";
import { slackSignature, verifySlackRequest } from "@/lib/slack-verify";
import {
  SlackApiError,
  slackAuthTest,
  slackCall,
  slackErrorMessage,
  slackLookupByEmail,
  slackPostMessage,
} from "@/lib/slack-api";
import { NO_SLACK, SLACK_REQUIRED_SCOPES } from "@alhc/core/slack";

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const render = (node: ReactNode) =>
  renderToStaticMarkup(
    <AppRouterContext.Provider value={router as never}>
      <ToastProvider>{node}</ToastProvider>
    </AppRouterContext.Provider>,
  );

// ---------------------------------------------------------------------------------------------------------
// Signatures

// Slack's documented example ("Verifying requests from Slack").
const DOC_SECRET = "8f742231b10e8888abcd99yyyzzz85a5";
const DOC_TIMESTAMP = "1531420618";
const DOC_BODY =
  "token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c";
const DOC_SIGNATURE = "v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503";

test("verifySlackRequest: Slack's own example passes", () => {
  assert.equal(slackSignature(DOC_SECRET, DOC_TIMESTAMP, DOC_BODY), DOC_SIGNATURE);
  assert.deepEqual(
    verifySlackRequest(DOC_SECRET, { timestamp: DOC_TIMESTAMP, signature: DOC_SIGNATURE }, DOC_BODY, Number(DOC_TIMESTAMP) + 10),
    { ok: true },
  );
});

test("verifySlackRequest: a good request now; a changed body, another secret, or a bad header fails", () => {
  const now = 1_800_000_000;
  const body = JSON.stringify({ type: "url_verification", challenge: "abc" });
  const sig = `v0=${createHmac("sha256", "s3cret").update(`v0:${now}:${body}`).digest("hex")}`;
  assert.deepEqual(verifySlackRequest("s3cret", { timestamp: String(now), signature: sig }, body, now), { ok: true });
  assert.deepEqual(verifySlackRequest("s3cret", { timestamp: String(now), signature: sig }, body + " ", now), {
    ok: false,
    reason: "bad_signature",
  });
  assert.deepEqual(verifySlackRequest("other", { timestamp: String(now), signature: sig }, body, now), {
    ok: false,
    reason: "bad_signature",
  });
  assert.deepEqual(verifySlackRequest("s3cret", { timestamp: String(now), signature: "v0=abc" }, body, now), {
    ok: false,
    reason: "bad_signature",
  });
  assert.deepEqual(verifySlackRequest("s3cret", { timestamp: String(now), signature: sig.toUpperCase() }, body, now), {
    ok: false,
    reason: "bad_signature",
  });
  assert.deepEqual(verifySlackRequest("s3cret", { timestamp: null, signature: sig }, body, now), { ok: false, reason: "missing" });
  assert.deepEqual(verifySlackRequest("", { timestamp: String(now), signature: sig }, body, now), { ok: false, reason: "missing" });
  assert.deepEqual(verifySlackRequest("s3cret", { timestamp: "12.5", signature: sig }, body, now), { ok: false, reason: "stale" });
});

test("verifySlackRequest: older or newer than 5 minutes is stale, even with a good signature", () => {
  const ts = 1_800_000_000;
  const body = "payload=%7B%7D";
  const sig = slackSignature("s3cret", String(ts), body);
  assert.equal(verifySlackRequest("s3cret", { timestamp: String(ts), signature: sig }, body, ts + 300).ok, true);
  assert.deepEqual(verifySlackRequest("s3cret", { timestamp: String(ts), signature: sig }, body, ts + 301), {
    ok: false,
    reason: "stale",
  });
  assert.deepEqual(verifySlackRequest("s3cret", { timestamp: String(ts), signature: sig }, body, ts - 301), {
    ok: false,
    reason: "stale",
  });
});

test("slack-verify compares in constant time and never logs", () => {
  const src = fs.readFileSync("src/lib/slack-verify.ts", "utf8");
  assert.match(src, /timingSafeEqual/);
  assert.match(src, /expected\.length !== given\.length/);
  assert.doesNotMatch(src, /console\./);
});

// ---------------------------------------------------------------------------------------------------------
// The Slack Web API caller

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function fakeSlack(answer: Record<string, unknown>, headers: Record<string, string> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json", ...headers } });
  }) as typeof fetch;
  return calls;
}

test("auth.test answers the token's scopes from x-oauth-scopes", async () => {
  const calls = fakeSlack({ ok: true, team_id: "T1", team: "AL", user_id: "U0BOT" }, { "x-oauth-scopes": "chat:write,users:read.email,channels:read" });
  const id = await slackAuthTest("xoxb-test");
  assert.deepEqual(id, { teamId: "T1", teamName: "AL", botUserId: "U0BOT", scopes: ["channels:read", "chat:write", "users:read.email"] });
  assert.equal(calls[0].url, "https://slack.com/api/auth.test");
  assert.equal(calls[0].init.redirect, "error");
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer xoxb-test");
});

test("missing_scope keeps what Slack said is needed, and the message names it", async () => {
  fakeSlack({ ok: false, error: "missing_scope", needed: "users:read.email", provided: "chat:write" });
  await assert.rejects(slackLookupByEmail("xoxb-test", "lee@example.com"), (error: unknown) => {
    assert.ok(error instanceof SlackApiError);
    assert.deepEqual(error.needed, ["users:read.email"]);
    assert.match(slackErrorMessage(error), /users:read\.email scope/);
    assert.match(slackErrorMessage(error), /reinstall/);
    return true;
  });
});

test("lookupByEmail: nobody is null; a deactivated account says so", async () => {
  fakeSlack({ ok: false, error: "users_not_found" });
  assert.equal(await slackLookupByEmail("xoxb-test", "nobody@example.com"), null);
  const calls = fakeSlack({
    ok: true,
    user: { id: "U0LEE", team_id: "T1", deleted: true, profile: { display_name: "", real_name: "Lee Linker" } },
  });
  const member = await slackLookupByEmail("xoxb-test", "lee@example.com");
  assert.deepEqual(member, { id: "U0LEE", teamId: "T1", name: "Lee Linker", deleted: true, isBot: false });
  assert.equal(calls[0].url, "https://slack.com/api/users.lookupByEmail?email=lee%40example.com");
});

test("postMessage posts JSON to a member id; invalid tokens read plainly", async () => {
  const calls = fakeSlack({ ok: true, channel: "D0DM", ts: "1700000000.000100" });
  assert.deepEqual(await slackPostMessage("xoxb-test", { channel: "U0LEE", text: "hi" }), { channel: "D0DM", ts: "1700000000.000100" });
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { unfurl_links: false, channel: "U0LEE", text: "hi" });
  fakeSlack({ ok: false, error: "invalid_auth" });
  await assert.rejects(slackCall("auth.test", "xoxb-bad"), (e: unknown) => {
    assert.match(slackErrorMessage(e), /didn’t accept the app’s token/);
    return true;
  });
  assert.match(slackErrorMessage(new SlackApiError("user_disabled")), /deactivated/);
  assert.match(slackErrorMessage(new TypeError("fetch failed")), /Couldn’t reach Slack/);
  await assert.rejects(slackCall("../evil", "x"), /invalid_method/);
});

// ---------------------------------------------------------------------------------------------------------
// The card

test("the card: nothing until the workspace's Slack is connected", () => {
  assert.doesNotMatch(render(<SlackLinkSection initial={NO_SLACK} />), /Slack/);
  const html = render(<SlackLinkSection initial={{ ...NO_SLACK, connected: true, teamName: "Autumn Lake" }} />);
  assert.match(html, /Connect your Slack account/);
  assert.match(html, /in Autumn Lake/);
});

test("the card: linked, and broken with Reconnect", () => {
  const linked = render(
    <SlackLinkCard teamName="AL" link={{ slackUserId: "U1", displayName: "Lee", linkedAt: null, broken: null }} onLinkChange={() => {}} />,
  );
  assert.match(linked, /Linked as <span[^>]*>Lee<\/span>/);
  assert.match(linked, /Unlink/);
  assert.doesNotMatch(linked, /Reconnect/);
  // Alone on its row, Unlink lines up with "Linked as …" (the ghost button's padding pulled back).
  assert.match(linked, /<button[^>]*data-slack-unlink="true"[^>]*class="[^"]*-ml-2/);
  const broken = render(
    <SlackLinkCard
      teamName="AL"
      link={{ slackUserId: "U1", displayName: "Lee", linkedAt: null, broken: "user_disabled" }}
      onLinkChange={() => {}}
    />,
  );
  assert.match(broken, /Slack can’t reach you any more/);
  assert.match(broken, /deactivated/);
  assert.match(broken, /Reconnect/);
  // Next to Reconnect it keeps its padding (a gap, not an overlap).
  assert.doesNotMatch(broken, /<button[^>]*data-slack-unlink="true"[^>]*class="[^"]*-ml-2/);
});

test("the card's code box: one-time-code, numbers only, Escape goes back a step", () => {
  const src = fs.readFileSync("src/components/settings/slack-link.tsx", "utf8");
  assert.match(src, /autoComplete="one-time-code"/);
  assert.match(src, /inputMode="numeric"/);
  assert.match(src, /event\.stopPropagation\(\)/);
  assert.match(src, /SLACK_RESEND_SECONDS/);
  const panel = fs.readFileSync("src/components/settings/settings-panel.tsx", "utf8");
  assert.match(panel, /<SlackLinkSection( onLinkedChange=\{setSlackLinked\})? \/>/);
});

test("the start action never logs the code or an address, and uses the service role only after the person's own check", () => {
  const src = fs.readFileSync("src/lib/actions/slack.ts", "utf8");
  const start = src.slice(src.indexOf("export async function startSlackLink"));
  assert.doesNotMatch(start.slice(0, start.indexOf("export async function confirmSlackLink")), /console\./);
  assert.ok(start.indexOf("slackLinkAllowed(ctx)") < start.indexOf("adminContext()"));
  assert.match(start, /randomInt\(0, 1_000_000\)/);
});

test("F21: every Slack look-up is counted first, and a typed address learns no Slack name", () => {
  const src = fs.readFileSync("src/lib/actions/slack.ts", "utf8");
  const start = src.slice(src.indexOf("export async function startSlackLink"), src.indexOf("export async function confirmSlackLink"));
  const counted = start.indexOf("noteSlackLinkLookup(admin, user.id)");
  assert.ok(counted > 0 && counted < start.indexOf("slackLookupByEmail("), "the limit applies before Slack is asked");
  assert.match(start, /sentTo: typed && typed !== ownEmail \? null : member\.name/);
  const sql = fs.readFileSync("../../supabase/migrations/20261203080000_dec3_b47_slack_link_a.sql", "utf8");
  assert.match(sql, /if recent >= 10 then\n\s+raise exception 'Too many tries in the last hour/);
  assert.match(sql, /grant execute on function public\.note_slack_link_lookup\(uuid\) to service_role;/);
});

// ---------------------------------------------------------------------------------------------------------
// The Admin console's checklist

test("the setup checklist: to-dos, the scopes to add, the URLs to paste", () => {
  const html = render(
    <SlackSetupChecklist
      settings={{ ...NO_SLACK, connected: true, teamName: "AL", grantedScopes: ["chat:write", "channels:read"], linkedPeople: 2 }}
      origin="https://app.example.com"
      signingSecretSet={false}
    />,
  );
  assert.match(html, /Slack setup/);
  assert.match(html, /to do/);
  assert.match(html, /users:read\.email/);
  assert.match(html, /SLACK_SIGNING_SECRET/);
  assert.match(html, /https:\/\/app\.example\.com\/api\/slack\/interactivity/);
  assert.match(html, /https:\/\/app\.example\.com\/api\/slack\/events/);
  assert.match(html, /2 people have linked/);
  assert.match(html, /reinstall the app/i);

  const ready = render(
    <SlackSetupChecklist
      settings={{ ...NO_SLACK, connected: true, grantedScopes: [...SLACK_REQUIRED_SCOPES] }}
      origin="https://app.example.com"
      signingSecretSet
    />,
  );
  assert.match(ready, /Ready/);
  assert.doesNotMatch(ready, /Scopes to add/);
});

test("the admin page passes only a yes / no about the signing secret", () => {
  const page = fs.readFileSync("src/app/(admin)/admin/integrations/page.tsx", "utf8");
  assert.match(page, /signingSecretSet=\{isSlackSigningConfigured\(\)\}/);
  assert.doesNotMatch(page, /SLACK_SIGNING_SECRET/);
});
