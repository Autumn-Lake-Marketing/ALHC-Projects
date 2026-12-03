// Dec 3 batch 47, slice S4 — note 3 (approvers told when they're made an approver) and note 12 (the Inbox card's
// "…" menu, Settings' "Turned off for" list and Slack column, email footer mute links, the mute confirm page).
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { InboxCard, describeInboxItem } from "@/components/inbox/inbox-card";
import { inboxMenuOptions } from "@/components/inbox/inbox-mute-menu";
import { NotificationMatrix, NotificationMutesList } from "@/components/settings/notification-settings";
import { ShellProvider } from "@/components/shell/shell-context";
import { TOAST_REGION_CLASS, ToastProvider } from "@/components/toast";
import { MuteConfirm, MuteLinkProblem } from "@/app/(app)/notifications/mute/mute-confirm";
import { approvalNotificationParts, notificationFooterLinks, renderEmail } from "@/lib/email";
import { layout, type OutboxRow } from "@/lib/email-layout";
import { DEFAULT_SIDEBAR_PREFS } from "@/lib/sidebar-prefs";
import type { InboxItem } from "@alhc/core/api/inbox/model";
import { resolveNotificationSettings } from "@alhc/core/notifications";

process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com";

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const member = { id: "me", email: "me@example.com", name: "Me", avatarUrl: null };

function render(node: ReactNode, pathname = "/inbox") {
  return renderToStaticMarkup(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={pathname}>
        <SearchParamsContext.Provider value={new URLSearchParams() as never}>
          <ShellProvider member={member as never} isWorkspaceAdmin={false} workspace={{ name: "ALHC", logoUrl: null }} initialSidebar={DEFAULT_SIDEBAR_PREFS}>
            <ToastProvider>{node}</ToastProvider>
          </ShellProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
}

const TASK = "0f1e2d3c-4b5a-4968-8776-655443322110";
const PROJECT = "11111111-2222-4333-8444-555555555555";

function inboxItem(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id: "i1",
    kind: "approval_requested",
    data: { event: "approver_added" },
    actorId: null,
    readAt: null,
    archivedAt: null,
    bookmarkedAt: null,
    createdAt: "2026-12-03T09:00:00Z",
    taskId: TASK,
    taskTitle: "Spring flyer",
    parentTitle: null,
    commentBody: null,
    message: null,
    teamMessage: null,
    statusUpdate: null,
    project: null,
    approval: null,
    emailFrom: null,
    ...overrides,
  };
}

const card = (item: InboxItem, withMenu = true) =>
  render(
    <ul>
      <InboxCard
        item={item}
        actor={undefined}
        state={{ read: false, archived: false, bookmarked: false }}
        density="detailed"
        active={false}
        href={`/inbox?task=${TASK}`}
        memberId="me"
        bookmarks
        onOpen={() => {}}
        onRead={() => {}}
        onArchive={() => {}}
        onBookmark={() => {}}
        {...(withMenu ? { onMute: () => {}, onTurnOffKind: () => {}, onOpenSettings: () => {} } : {})}
      />
    </ul>,
  );

test("note 3: a 'made you an approver' card says so and opens the task, not a review", () => {
  const item = inboxItem();
  assert.deepEqual(describeInboxItem(item), {
    ruleName: null,
    verb: "made you an approver of",
    detail: "You’ll be asked to decide when it’s sent for approval.",
  });
  const html = card(item);
  assert.match(html, /made you an approver of/);
  assert.ok(!/\/approve\//.test(html), "no review link before a round exists");
  assert.ok(!/Open review/.test(html));
});

test("note 12: the card's '…' button is there with an accessible name only when the view wires the menu", () => {
  const html = card(inboxItem({ kind: "assigned", data: {} }));
  assert.match(html, /aria-label="More actions for “Spring flyer”"/);
  assert.match(html, /data-tooltip="More actions"/);
  const plain = card(inboxItem({ kind: "assigned", data: {} }), false);
  assert.ok(!/More actions for/.test(plain), "older callers render no menu");
});

test("note 12: the menu's rows (source): task, project, type, Notification settings", () => {
  const source = fs.readFileSync(new URL("../../src/components/inbox/inbox-mute-menu.tsx", import.meta.url), "utf8");
  for (const row of ["Turn off for this task", "Turn off for this project", "Turn off this type", "Notification settings"]) {
    assert.ok(source.includes(row), row);
  }
  const view = fs.readFileSync(new URL("../../src/components/inbox/inbox-view.tsx", import.meta.url), "utf8");
  assert.match(view, /label: "Undo"/, "the toast offers Undo");
  assert.match(view, /muteToastText\(/);
});

test("review F14: access-request cards offer no mute and no 'Turn off this type'", () => {
  const request = inboxItem({ kind: "rule", data: { access_request: true, access_request_id: "r1" }, project: { id: PROJECT, name: "Web" } as never });
  assert.equal(inboxMenuOptions(request).mutable, false);
  assert.equal(inboxMenuOptions(inboxItem({ kind: "rule", data: {} })).mutable, true);
  const source = fs.readFileSync(new URL("../../src/components/inbox/inbox-mute-menu.tsx", import.meta.url), "utf8");
  assert.match(source, /\{mutable \? \(\s*<>\s*<MenuItem[\s\S]{0,200}onTurnOffKind/, "the type row is behind `mutable`");
});

test("Settings: the new row; the Slack column only once Slack is linked; the mutes list", () => {
  const settings = resolveNotificationSettings([], true);
  const html = render(<NotificationMatrix email="me@example.com" settings={settings} onCommentEmailChange={() => {}} sending />);
  assert.match(html, /Someone asks you to approve/);
  assert.match(html, /Approval decisions/);
  assert.ok(!/>Slack</.test(html), "no Slack column by default");
  assert.match(html, /aria-label="Someone asks you to approve: Inbox"/);
  const slack = render(
    <NotificationMatrix email="me@example.com" settings={settings} onCommentEmailChange={() => {}} sending slackLinked />,
  );
  assert.match(slack, />Slack</);
  assert.match(slack, /aria-label="Task assignments: Slack"/);

  const list = render(
    <NotificationMutesList
      mutes={[
        { id: "m1", scope: "task", targetId: TASK, name: "Spring flyer", createdAt: "2026-12-03T00:00:00Z" },
        { id: "m2", scope: "project", targetId: null, name: null, createdAt: "2026-12-02T00:00:00Z" },
      ]}
    />,
  );
  assert.match(list, /Task “Spring flyer”/);
  assert.match(list, /A project you can no longer open/);
  assert.match(list, /aria-label="Turn notifications back on for Task “Spring flyer”"/);
  assert.match(render(<NotificationMutesList mutes={[]} />), /Nothing is turned off/);
});

function row(extra: Partial<OutboxRow>): OutboxRow {
  return {
    id: "00000000-0000-4000-8000-0000000000e1",
    task_id: null,
    rule_id: null,
    to_email: "someone@example.net",
    template: "custom",
    subject: null,
    payload: {},
    status: "sending",
    attempts: 1,
    last_error: null,
    provider_message_id: null,
    send_after: "2026-12-03T00:00:00Z",
    sent_at: null,
    created_at: "2026-12-03T00:00:00Z",
    updated_at: "2026-12-03T00:00:00Z",
    deleted_at: null,
    to_profile_id: "00000000-0000-4000-8000-0000000000p1",
    comment_id: null,
    max_attempts: 5,
    delivery_status: null,
    delivery_event_at: null,
    delivery_detail: null,
    ...extra,
  } as OutboxRow;
}

const muteLinks = {
  task: `https://app.example.com/notifications/mute?t=alhc_mute_${"a".repeat(64)}&s=task`,
  project: `https://app.example.com/notifications/mute?t=alhc_mute_${"a".repeat(64)}&s=project`,
};

test("note 3 email: 'made you an approver' opens the task, with no review link", () => {
  assert.deepEqual(approvalNotificationParts({ event: "approver_added" }, "Ed", "“Flyer”"), {
    heading: "Ed made you an approver of “Flyer”",
    action: "Open task",
  });
  const email = renderEmail(
    row({
      payload: {
        kind: "notification",
        item_kind: "approval_requested",
        category: "approval_request",
        actor_name: "Ed Editor",
        title: "Flyer",
        path: `/projects/${PROJECT}?task=${TASK}`,
        task_id: TASK,
        project_id: PROJECT,
        data: { event: "approver_added" },
      },
    }),
  );
  assert.equal(email.subject, "Ed Editor made you an approver of “Flyer”");
  assert.ok(email.html.includes(`https://app.example.com/projects/${PROJECT}?task=${TASK}`));
  assert.ok(!email.html.includes("/approve/"), "nothing to review yet");
});

test("note 12 emails: mute links in notification and comment emails, settings link always", () => {
  const notification = row({
    payload: { kind: "notification", item_kind: "assigned", actor_name: "Ed", title: "Flyer", path: "/my-tasks", task_id: TASK, data: {} },
  });
  const withLinks = renderEmail(notification, { muteLinks });
  for (const label of ["Mute this task", "Mute this project", "Notification settings"]) {
    assert.ok(withLinks.html.includes(`>${label}</a>`), `html: ${label}`);
    assert.ok(withLinks.text.includes(`${label}: `), `text: ${label}`);
  }
  assert.ok(withLinks.html.includes("&#38;s=task"), "hrefs are escaped");
  const settingsOnly = renderEmail(notification);
  assert.ok(!settingsOnly.html.includes("Mute this task"));
  assert.ok(settingsOnly.html.includes(">Notification settings</a>"));

  const comment = renderEmail(
    row({
      task_id: TASK,
      comment_id: "00000000-0000-4000-8000-0000000000c1",
      payload: { kind: "comment", task_title: "Flyer", author_name: "Ed", comment_body: "Hi", project_id: null },
    }),
    { muteLinks: { task: muteLinks.task, project: null } },
  );
  assert.ok(comment.html.includes(">Mute this task</a>"));
  assert.ok(!comment.html.includes("Mute this project"));
  assert.deepEqual(notificationFooterLinks(null, null), [], "no origin, no links");
});

test("layout footerLinks: escaped, one line, joined with a dot", () => {
  const email = layout("Hi", ["Body"], [], { footerLinks: [{ label: "A <b>", href: "https://x.example/?a=1&b=2" }, { label: "B", href: "https://y.example" }] });
  assert.ok(email.html.includes("A &#60;b&#62;"));
  assert.ok(email.html.includes("https://x.example/?a=1&#38;b=2"));
  assert.ok(email.html.includes("&middot;"));
  assert.ok(email.text.includes("A <b>: https://x.example/?a=1&b=2"));
});

test("note 12 page: confirm (changes nothing until the button), and its problems", () => {
  const html = render(
    <MuteConfirm
      token={`alhc_mute_${"a".repeat(64)}`}
      initialScope="project"
      task={{ id: TASK, name: "Flyer" }}
      project={{ id: PROJECT, name: "Design" }}
      muted={{ task: false, project: false }}
    />,
    "/notifications/mute",
  );
  assert.match(html, /Turn off notifications for this project\?/);
  assert.match(html, /Just this task/);
  assert.match(html, /Everything in “Design”/);
  assert.match(html, />Turn off notifications</);
  const already = render(
    <MuteConfirm token="t" initialScope="task" task={{ id: TASK, name: "Flyer" }} project={null} muted={{ task: true, project: false }} />,
    "/notifications/mute",
  );
  assert.match(already, /Already turned off/);
  assert.match(render(<MuteLinkProblem status="expired" email={null} />), /This link expired/);
  assert.match(render(<MuteLinkProblem status="other_person" email="me@example.com" />), /You’re signed in as me@example.com/);
  const headers = fs.readFileSync(new URL("../../security-headers.ts", import.meta.url), "utf8");
  assert.match(headers, /"\/notifications\/mute"/, "no referrer from the page with the token");
});

test("screenshot at 390 px: toasts keep 16 px on both sides; card actions never cover the task name", () => {
  assert.match(TOAST_REGION_CLASS, /\bleft-4\b/);
  assert.match(TOAST_REGION_CLASS, /(^|\s)right-4(\s|$)/, "a right gutter on phones");
  assert.ok(!/(^|\s)w-full(\s|$)/.test(TOAST_REGION_CLASS), "no full-width box pushed right by left-4");
  const src = fs.readFileSync(new URL("../../src/components/inbox/inbox-card.tsx", import.meta.url), "utf8");
  const actions = /const ACTIONS =\s*"([^"]+)"/.exec(src)?.[1] ?? "";
  assert.ok(actions.includes("max-sm:relative") && actions.includes("max-sm:opacity-100"), "in the row on a phone, not floating over it");
});
