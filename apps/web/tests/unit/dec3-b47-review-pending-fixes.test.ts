// Batch 47 review fixes, area "pending":
//  (B) the pane's pending subtasks wait for a fetched copy of the task, not a live patch: a live message
//      changes task.subtasks without the server deciding anything, so it must never drop a pending row;
//  (C) signed file links (query/attachment-links.ts) are cleared when a different person signs in.
// (A), a saved row kept after the asks run out, is in dec3-b47-s5-pending-regression.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import { afterEach, mock, test } from "node:test";

// The browser side of the query cache only keeps one client off the server (isServer is read when
// @tanstack/query-core loads): pretend to be a browser before importing anything that uses it.
(globalThis as { window?: unknown }).window ??= globalThis;

const pending = await import("@/lib/pending-creates");
const store = await import("@/components/task/task-pane-store");
const { getQueryClient } = await import("@alhc/core/query/browser-client");
const { patchStamped, readStamped } = await import("@alhc/core/query/stamped");
const { queryKeys } = await import("@alhc/core/query/keys");
const links = await import("@alhc/core/query/attachment-links");

afterEach(() => {
  pending.resetPendingCreatesForTests();
  mock.timers.reset();
});

const SCOPE = "subtasks:task-1";

test("B: a live patch of the task's subtasks never drops a pending subtask (only a fetched copy decides)", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  pending.resetPendingCreatesForTests();
  let asked = 0;
  pending.registerPendingAsker(SCOPE, () => {
    asked += 1;
  });
  const hidden: string[] = [];
  pending.onPendingHidden(SCOPE, (entry) => hidden.push(entry.title));
  // The pane's copy: its subtasks, and when the last fetch landed (the token the pane now passes).
  const fetchedAt = 500;
  const first = [{ id: "s1", title: "Old" }];
  pending.notePendingScope(SCOPE, first, fetchedAt);
  pending.addPendingCreate(SCOPE, "New one", undefined, first).settle({ savedId: "s2" });
  mock.timers.tick(pending.PENDING_FIRST_ASK_MS);
  assert.equal(asked, 1, "it asked the pane for a fresh copy");
  // A live message renames s1: task.subtasks is a new array, but no fetch landed.
  const patched = [{ id: "s1", title: "Old, renamed" }];
  pending.notePendingScope(SCOPE, patched, fetchedAt);
  mock.timers.tick(0);
  assert.equal(pending.pendingCreatesSnapshot().length, 1, "still pending after a live patch");
  assert.deepEqual(hidden, []);
  // Before the fix the subtasks array itself was the token: the same patch counted as the server deciding.
  pending.notePendingScope(SCOPE, [...patched], [...patched]);
  mock.timers.tick(0);
  assert.equal(pending.pendingCreatesSnapshot().length, 0, "an array token drops it (what the fix avoids)");
});

test("B: a live patch that carries the saved subtask still resolves the row (matching ids)", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  pending.resetPendingCreatesForTests();
  pending.registerPendingAsker(SCOPE, () => {});
  pending.notePendingScope(SCOPE, [], 500);
  pending.addPendingCreate(SCOPE, "New one", undefined, []).settle({ savedId: "s2" });
  pending.notePendingScope(SCOPE, [{ id: "s2", title: "New one" }], 500);
  mock.timers.tick(0);
  assert.equal(pending.pendingCreatesSnapshot().length, 0);
});

test("B: the pane's fetched-at token moves when a server copy lands, never on a live patch", () => {
  const id = "task-fetched-at";
  const task = { id, subtasks: [] } as unknown as import("@alhc/core/api/task-pane/model").TaskDetail;
  store.primeTaskPane(id, { task, context: null, loadedAt: 100 });
  assert.equal(store.taskPaneFetchedAt(id), 100);
  // A live message patches the copy: the cached entry now counts as read later, the token stays.
  const client = getQueryClient();
  patchStamped(client, queryKeys.task(id), (value) => ({ ...(value as object), subtasks: [{ id: "x" }] }) as typeof task, 250);
  assert.equal(readStamped(client, queryKeys.task(id))?.loadedAt, 250);
  assert.equal(store.taskPaneFetchedAt(id), 100, "a live patch isn't a server copy");
  // An older server render doesn't win, so it doesn't move the token either; a newer one does.
  store.primeTaskPane(id, { task, context: null, loadedAt: 200 });
  assert.equal(store.taskPaneFetchedAt(id), 100);
  store.primeTaskPane(id, { task, context: null, loadedAt: 300 });
  assert.equal(store.taskPaneFetchedAt(id), 300);
});

test("B: the subtask list passes the fetched-at token, not the live subtasks array, as its server copy", () => {
  const source = fs.readFileSync("src/components/task/task-subtasks.tsx", "utf8");
  const call = source.match(/usePendingCreates\(pendingScope, task\.subtasks, \{[\s\S]*?\}\);/)?.[0] ?? "";
  assert.match(call, /serverCopy: paneFetched \?\? 0/);
  assert.match(call, /serverCopyStartedAt: paneFetched\?\.startedAt/);
  assert.doesNotMatch(call, /serverCopy: task\.subtasks/);
  assert.match(source, /useTaskPaneFetchedAt\(task\.id\)/);
});

test("C: signed file links are forgotten when a different person signs in, kept for the same person", () => {
  links.clearAttachmentLinks();
  const link = { url: "https://storage.example/a?token=1", expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  getQueryClient("person-a");
  links.rememberAttachmentLink("file-1", "thumb", link);
  getQueryClient("person-a");
  assert.deepEqual(links.peekAttachmentLink("file-1", "thumb"), link, "same person: kept");
  getQueryClient("person-b");
  assert.equal(links.peekAttachmentLink("file-1", "thumb"), undefined, "another person: gone");
});

test("round 2 (Codex F4): a fetch sent before the save answered can't drop a saved subtask; one sent after can", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  pending.resetPendingCreatesForTests();
  let asked = 0;
  pending.registerPendingAsker(SCOPE, () => {
    asked += 1;
  });
  const hidden: string[] = [];
  pending.onPendingHidden(SCOPE, (entry) => hidden.push(entry.title));
  const early = { loadedAt: 400, startedAt: 999_000 };
  pending.notePendingScope(SCOPE, [], { loadedAt: 300 }, 998_000);
  pending.addPendingCreate(SCOPE, "New one", undefined, []).settle({ savedId: "s2" });
  const savedAt = Date.now();
  mock.timers.tick(pending.PENDING_FIRST_ASK_MS);
  assert.equal(asked, 1);
  // The fetch that went out before the save lands now, without the subtask.
  pending.notePendingScope(SCOPE, [], early, early.startedAt);
  mock.timers.tick(0);
  assert.equal(pending.pendingCreatesSnapshot().length, 1, "an early fetch keeps the row");
  assert.deepEqual(hidden, []);
  // A fetch sent after the save lands without it: the view hides it.
  pending.notePendingScope(SCOPE, [], { loadedAt: 500, startedAt: savedAt + 2000 }, savedAt + 2000);
  mock.timers.tick(0);
  assert.equal(pending.pendingCreatesSnapshot().length, 0);
  assert.deepEqual(hidden, ["New one"]);
});

test("round 2 (Codex F4): the pure rule", () => {
  const entry = {
    key: "k",
    scope: SCOPE,
    title: "X",
    known: new Set<string>(),
    savedId: "s",
    addedAt: 0,
    savedAt: 100,
    askedAt: 200,
    copyAtAsk: "A",
    asks: 1,
  };
  assert.equal(pending.pendingCreateFate(entry, [], "B", 300, 50), "wait");
  assert.equal(pending.pendingCreateFate(entry, [], "B", 300, 150), "drop");
  assert.equal(pending.pendingCreateFate(entry, [], "B", 300), "drop", "no start time: decides as before");
  assert.equal(pending.pendingCreateFate(entry, [{ id: "s", title: "X" }], "B", 300, 50), "resolved");
});

test("round 2 (Opus N1): every fetch whose answer wins notes the copy with when it went out", async () => {
  const { taskPaneQuery } = await import("@alhc/core/query/task-pane");
  const client = getQueryClient();
  const noted: [number, number][] = [];
  const options = taskPaneQuery(client, "task-n1", async () => ({ task: null, context: null, loadedAt: 900 }), (loadedAt, startedAt) =>
    noted.push([loadedAt, startedAt]),
  );
  await client.fetchQuery({ ...options, staleTime: 0 });
  assert.equal(noted.length, 1);
  assert.equal(noted[0][0], 900);
  assert.equal(typeof noted[0][1], "number");
  // Its gc timer would keep the test process alive.
  client.removeQueries({ queryKey: queryKeys.task("task-n1") });
});
