// Batch 47, Avi's note 7: a task added quickly, then a fast click elsewhere, vanished until a reload.
// The click (opening a task, closing the pane) is a history write Next turns into a RESTORE, which throws
// away the create's refreshed page (and the one follow-up refresh Next asks for, which it never asks
// again). The pending row was removed on a 2.5 s timer whether or not the page had the saved task yet, so
// nothing was left on screen. Now the row stays until a server copy of the page decides, asking for a
// fresh copy when none comes.
import assert from "node:assert/strict";
import fs from "node:fs";
import { afterEach, mock, test } from "node:test";
import {
  PENDING_ASK_RETRY_MS,
  PENDING_FIRST_ASK_MS,
  PENDING_MAX_ASKS,
  PENDING_MAX_MS,
  addPendingCreate,
  notePendingScope,
  onPendingHidden,
  pendingCreateFate,
  pendingCreatesSnapshot,
  registerPendingAsker,
  resetPendingCreatesForTests,
  type PendingCreate,
} from "@/lib/pending-creates";

const SCOPE = "tasks:p:s";
const T0 = 1_000_000;

afterEach(() => {
  resetPendingCreatesForTests();
  mock.timers.reset();
});

const inScope = () => pendingCreatesSnapshot().filter((e) => e.scope === SCOPE);

function start() {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: T0 });
  resetPendingCreatesForTests();
  let asked = 0;
  const unregister = registerPendingAsker(SCOPE, () => {
    asked += 1;
  });
  const hidden: string[] = [];
  onPendingHidden(SCOPE, (entry) => hidden.push(entry.title));
  const copyA = { copy: "A" };
  notePendingScope(SCOPE, [], copyA);
  return { asked: () => asked, unregister, hidden, copyA };
}

// ---- the regression ---------------------------------------------------------------------------------

test("note 7: a saved task the page hasn't shown yet keeps its pending row past the old 2.5 s timer", () => {
  const s = start();
  const handle = addPendingCreate(SCOPE, "Call the vendor", { atTop: false }, []);
  handle.settle({ savedId: "t1" });
  // The refreshed page carrying t1 was discarded by the fast click: no new copy arrives.
  mock.timers.tick(2600);
  assert.equal(inScope().length, 1, "the pending row is still on screen");
  assert.equal(s.asked(), 1, "it asked the page for a fresh copy once");
  // That refresh was discarded too (a second click): nothing arrives, so it asks again.
  mock.timers.tick(PENDING_ASK_RETRY_MS);
  assert.equal(s.asked(), 2);
  assert.equal(inScope().length, 1);
  // The copy with t1 lands: the row gives way to it.
  notePendingScope(SCOPE, [{ id: "t1", title: "Call the vendor" }], { copy: "B" });
  mock.timers.tick(0);
  assert.equal(inScope().length, 0);
  assert.deepEqual(s.hidden, [], "it was shown, not hidden");
});

test("note 7: a slow page render that lands after the old timer still meets the pending row", () => {
  const s = start();
  addPendingCreate(SCOPE, "Logo", undefined, []).settle({ savedId: "t1" });
  mock.timers.tick(2900);
  assert.equal(inScope().length, 1, "never vanished while the page rendered");
  notePendingScope(SCOPE, [{ id: "t1", title: "Logo" }], { copy: "slow" });
  mock.timers.tick(0);
  assert.equal(inScope().length, 0);
  assert.equal(s.asked(), 1);
});

test("a filtered view: a copy asked for after the save without the task drops the row and says so", () => {
  const s = start();
  addPendingCreate(SCOPE, "Hidden one", undefined, []).settle({ savedId: "t9" });
  // The save's own page arrives without it: not final yet (it may predate the save), so it asks.
  notePendingScope(SCOPE, [], { copy: "B" });
  mock.timers.tick(0);
  assert.equal(s.asked(), 1);
  assert.equal(inScope().length, 1);
  // The page asked for after the save doesn't have it either: the view hides it.
  notePendingScope(SCOPE, [], { copy: "C" });
  mock.timers.tick(0);
  assert.equal(inScope().length, 0);
  assert.deepEqual(s.hidden, ["Hidden one"]);
  mock.timers.tick(PENDING_ASK_RETRY_MS * 3);
  assert.equal(s.asked(), 1, "no more asks once it's gone");
});

test("the asks run out: it stops asking but keeps a saved row until a server copy decides", () => {
  const s = start();
  addPendingCreate(SCOPE, "Lost", undefined, []).settle({ savedId: "t1" });
  mock.timers.tick(PENDING_FIRST_ASK_MS);
  for (let i = 0; i < PENDING_MAX_ASKS; i += 1) {
    assert.equal(inScope().length, 1);
    mock.timers.tick(PENDING_ASK_RETRY_MS);
  }
  assert.equal(s.asked(), PENDING_MAX_ASKS);
  // Review fix: this used to drop the row here (about 13.5 s after the save), with no copy deciding.
  assert.equal(inScope().length, 1, "still on screen after the last ask");
  mock.timers.tick(PENDING_MAX_MS * 3);
  assert.equal(inScope().length, 1, "no timer removes a saved row");
  assert.equal(s.asked(), PENDING_MAX_ASKS, "no more asks");
  assert.deepEqual(s.hidden, []);
  // The next server copy decides: it has the task, so the row gives way to it.
  notePendingScope(SCOPE, [{ id: "t1", title: "Lost" }], { copy: "late" });
  mock.timers.tick(0);
  assert.equal(inScope().length, 0);
  assert.deepEqual(s.hidden, [], "shown, not hidden");
});

test("the asks run out, then a copy without the task arrives: the view hides it, the row goes", () => {
  const s = start();
  addPendingCreate(SCOPE, "Filtered", undefined, []).settle({ savedId: "t1" });
  mock.timers.tick(PENDING_FIRST_ASK_MS + PENDING_ASK_RETRY_MS * PENDING_MAX_ASKS + 5000);
  assert.equal(inScope().length, 1);
  notePendingScope(SCOPE, [], { copy: "late" });
  mock.timers.tick(0);
  assert.equal(inScope().length, 0);
  assert.deepEqual(s.hidden, ["Filtered"]);
});

test("a scope no longer on screen can't ask: its saved rows go", () => {
  const s = start();
  addPendingCreate(SCOPE, "Gone", undefined, []).settle({ savedId: "t1" });
  s.unregister();
  mock.timers.tick(PENDING_FIRST_ASK_MS);
  assert.equal(inScope().length, 0);
  assert.equal(s.asked(), 0);
});

test("a refused save takes the row away at once; one still saving stays until the cap", () => {
  start();
  const refused = addPendingCreate(SCOPE, "No", undefined, []);
  refused.settle({ failed: true });
  assert.equal(inScope().length, 0);
  addPendingCreate(SCOPE, "Slow save", undefined, []);
  mock.timers.tick(PENDING_MAX_MS - 1);
  assert.equal(inScope().length, 1, "a save still on its way keeps its row");
  mock.timers.tick(1);
  assert.equal(inScope().length, 0);
});

// ---- the pure rule ----------------------------------------------------------------------------------

function entry(over: Partial<PendingCreate> = {}): PendingCreate {
  return {
    key: "k",
    scope: SCOPE,
    title: "Logo",
    known: new Set(["old"]),
    savedId: null,
    addedAt: 0,
    savedAt: null,
    askedAt: null,
    asks: 0,
    ...over,
  };
}

test("pendingCreateFate", () => {
  const A = {};
  const B = {};
  // Saving: shown until the cap.
  assert.equal(pendingCreateFate(entry(), [], A, 1000), "show");
  assert.equal(pendingCreateFate(entry(), [], A, PENDING_MAX_MS), "drop");
  // Saved and on the list: resolved (also by title before the id, never an older row of that title).
  assert.equal(pendingCreateFate(entry({ savedId: "t1", savedAt: 0 }), [{ id: "t1", title: "x" }], A, 10), "resolved");
  assert.equal(pendingCreateFate(entry(), [{ id: "new", title: "Logo" }], A, 10), "resolved");
  assert.equal(pendingCreateFate(entry(), [{ id: "old", title: "Logo" }], A, 10), "show");
  // Saved, same copy: shown, then asks after the first wait.
  const saved = entry({ savedId: "t1", savedAt: 100, copyAtSettle: A });
  assert.equal(pendingCreateFate(saved, [], A, 100 + PENDING_FIRST_ASK_MS - 1), "show");
  assert.equal(pendingCreateFate(saved, [], A, 100 + PENDING_FIRST_ASK_MS), "ask");
  // A copy arrived since the save without it: ask, never drop (it may predate the save).
  assert.equal(pendingCreateFate(saved, [], B, 200), "ask");
  // Asked: a newer copy without it drops; the same copy waits, then asks again, then gives up.
  const asked = { ...saved, askedAt: 2000, copyAtAsk: A, asks: 1 };
  assert.equal(pendingCreateFate(asked, [], B, 2001), "drop");
  assert.equal(pendingCreateFate(asked, [], A, 2000 + PENDING_ASK_RETRY_MS - 1), "show");
  assert.equal(pendingCreateFate(asked, [], A, 2000 + PENDING_ASK_RETRY_MS), "ask");
  // Out of asks with no new copy: keeps showing (no timer drops a saved row); a new copy still decides.
  assert.equal(pendingCreateFate({ ...asked, asks: PENDING_MAX_ASKS }, [], A, 2000 + PENDING_ASK_RETRY_MS), "show");
  assert.equal(pendingCreateFate({ ...asked, asks: PENDING_MAX_ASKS }, [], A, 2000 + PENDING_MAX_MS * 4), "show");
  assert.equal(pendingCreateFate({ ...asked, asks: PENDING_MAX_ASKS }, [], B, 2000 + PENDING_MAX_MS * 4), "drop");
});

// ---- every caller passes its real server copy --------------------------------------------------------

test("callers tell the store which server copy their list came from", () => {
  for (const view of ["list-view", "board-view"]) {
    const source = fs.readFileSync(`src/components/project/${view}.tsx`, "utf8");
    const rows = source.match(/<PendingTaskRows[\s\S]*?\/>/g) ?? [];
    assert.ok(rows.length >= 2, `${view} draws pending rows`);
    for (const row of rows) assert.match(row, /serverCopy=\{serverTasks\}/, `${view} passes the server's tasks`);
  }
  const shared = fs.readFileSync("src/components/project/shared.tsx", "utf8");
  assert.match(shared, /usePendingCreates\(pendingTaskScope\(projectId, sectionId\), tasks, \{[\s\S]*?serverCopy/);
  const checklist = fs.readFileSync("src/components/my-tasks/checklist.tsx", "utf8");
  assert.match(checklist, /usePendingCreates\(QUICK_ADD_PENDING_SCOPE, [\s\S]*?serverCopy/);
  const subtasks = fs.readFileSync("src/components/task/task-subtasks.tsx", "utf8");
  assert.match(subtasks, /ask: \(\) => refreshTaskPane\(task\.id\)/);
  const store = fs.readFileSync("src/lib/pending-creates.ts", "utf8");
  assert.doesNotMatch(store, /PENDING_SETTLE_MS/, "no timer removes a saved row any more");
});
