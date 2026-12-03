"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { requestLiveRefresh } from "@/lib/live";

// Nov 2 notes (batch 16, 121): a new task or subtask shows the moment Enter is pressed. Adding one puts a
// pending row into this store under a scope (a project section's add box, a task's subtask list, the My
// tasks quick add); the List, Board, checklist, and the pane draw it (typed title, no number yet) where
// the saved one will land, and it gives way to the saved row as soon as the page's own list has it — by
// the id the save returned, or, before that answer, by a new id with the same title. A refused save takes
// it away (the toast says why).
//
// Batch 47 (Avi's note 7): a saved row stays until a server copy of the page decides. It used to go 2.5 s
// after the save whether or not the page had the saved task, and the page's copy with the task can be
// lost: any history write without Next's own state (opening or closing a task, a panel, the Calendar and
// Timeline period) is a RESTORE that discards the router action in flight — the create's refreshed page,
// then the one follow-up refresh Next asks for, which it never asks again. So a quick add followed by a
// fast click or two vanished until a reload. Now, once saved, the row stays while the page's copy is the
// one it had; after a moment it asks the scope for a fresh copy (a page refresh, or the pane's refetch),
// and again if no copy arrives (that refresh was discarded too), up to PENDING_MAX_ASKS times. A copy
// rendered after an ask that still doesn't have it means the view hides it (a filter, a later page):
// the row goes and the scope may say why. When the asks run out with no new copy, it stops asking but
// keeps the row: no timer removes a saved row, only a server copy (the next render or fetch) decides.
//
// Review round 2 (Codex F4): a copy whose request went out before the save answered can't decide either
// (it may have read before the task existed, and the copy asked for after the save may still be on its way).
// A scope that knows when each copy's request started says so (`serverCopyStartedAt`, this device's clock);
// such an early copy only becomes the one the row waits past ("wait"), and only a copy asked for after the
// save can retire a missing saved row. A copy without a start time (a page's server render) decides as before.

export type PendingCreate = {
  key: string;
  scope: string;
  title: string;
  // Ids the scope's list had when it was added: the saved row is a new id.
  known: ReadonlySet<string>;
  // The saved row's id, once the save answered.
  savedId: string | null;
  addedAt: number;
  // Free-form details the drawing side needs (the task's kind, top or bottom of the section).
  meta?: Record<string, unknown>;
  // When the save answered (null while saving), and the scope's server copy at that moment.
  savedAt?: number | null;
  copyAtSettle?: unknown;
  // The last time this row asked for a fresh copy, the copy it had then, and how many times it asked.
  askedAt?: number | null;
  copyAtAsk?: unknown;
  asks?: number;
};

type Item = { id: string; title: string };

export const PENDING_CREATE_PREFIX = "pending-create-";
// Time for the save's own refreshed page to land before the row asks for a copy itself.
export const PENDING_FIRST_ASK_MS = 1500;
// No new copy this long after an ask: that refresh was probably discarded too, ask again.
export const PENDING_ASK_RETRY_MS = 3000;
export const PENDING_MAX_ASKS = 4;
// A save that never answers is never left behind (from the add). A saved row has no cap: it waits for a
// server copy to decide, however long that takes.
export const PENDING_MAX_MS = 30_000;

export type PendingFate = "show" | "resolved" | "drop" | "ask" | "wait";

let entries: PendingCreate[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const snapshot = () => entries;
const empty: PendingCreate[] = [];
// The list each scope rendered last (so the next add knows which ids are old).
const latest = new Map<string, readonly Item[]>();
// What each scope committed last: its list and the token of the server copy it came from.
const committed = new Map<string, { items: readonly Item[]; copy: unknown; startedAt?: number }>();
// How each mounted scope gets a fresh server copy, and who wants to hear when a saved row is hidden.
const askers = new Map<string, Set<() => void>>();
const hiddenListeners = new Map<string, Set<(entry: PendingCreate) => void>>();
let tickTimer: ReturnType<typeof setTimeout> | null = null;
let tickAt = Number.POSITIVE_INFINITY;

export function isPendingCreateId(id: string) {
  return id.startsWith(PENDING_CREATE_PREFIX);
}

// Whether the page's list already shows the saved row for this pending one.
export function pendingCreateResolved(entry: Pick<PendingCreate, "known" | "savedId" | "title">, items: readonly Item[]): boolean {
  if (entry.savedId) return items.some((item) => item.id === entry.savedId);
  const title = entry.title.trim();
  return items.some((item) => !entry.known.has(item.id) && item.title.trim() === title);
}

// What happens to a pending row given the scope's list and server copy now. Pure (unit-tested).
//  - resolved: the list has the saved row;
//  - show: keep drawing it;
//  - ask: get a fresh server copy (the save's own may have been discarded);
//  - drop: a copy rendered after an ask doesn't have it (the view hides it), or a save that never
//    answered. Asks that ran out keep the row (show) until a copy arrives;
//  - wait: a new copy whose request went out before the save answered (`copyStartedAt`): it can't decide,
//    keep the row and wait for a later one.
export function pendingCreateFate(entry: PendingCreate, items: readonly Item[], copy: unknown, now: number, copyStartedAt?: number): PendingFate {
  if (pendingCreateResolved(entry, items)) return "resolved";
  const savedAt = entry.savedAt ?? null;
  if (savedAt === null) return now - entry.addedAt >= PENDING_MAX_MS ? "drop" : "show";
  const askedAt = entry.askedAt ?? null;
  const asks = entry.asks ?? 0;
  if (askedAt !== null) {
    if (copy !== entry.copyAtAsk) return typeof copyStartedAt === "number" && copyStartedAt < savedAt ? "wait" : "drop";
    if (asks < PENDING_MAX_ASKS && now - askedAt >= PENDING_ASK_RETRY_MS) return "ask";
    return "show";
  }
  // Not asked yet. A copy that arrived since the save without the row isn't final (it may have been
  // asked for before the task was saved): ask for one now.
  if (copy !== entry.copyAtSettle) return "ask";
  if (now - savedAt >= PENDING_FIRST_ASK_MS) return "ask";
  return "show";
}

// When this row's fate may change without a new copy arriving.
function nextDeadline(entry: PendingCreate): number {
  const savedAt = entry.savedAt ?? null;
  if (savedAt === null) return entry.addedAt + PENDING_MAX_MS;
  const askedAt = entry.askedAt ?? null;
  if (askedAt === null) return savedAt + PENDING_FIRST_ASK_MS;
  // Out of asks: only a new server copy changes anything now (notePendingScope ticks then).
  return (entry.asks ?? 0) < PENDING_MAX_ASKS ? askedAt + PENDING_ASK_RETRY_MS : Number.POSITIVE_INFINITY;
}

// The pending rows of a scope the list hasn't caught up with, oldest first. Each saved row resolves at most
// one pending row (two "Logo" rows added back to back stay two until both are saved).
export function unresolvedPendingCreates(scope: string, items: readonly Item[], all: readonly PendingCreate[]): PendingCreate[] {
  const claimed = new Set<string>();
  const out: PendingCreate[] = [];
  for (const entry of all) {
    if (entry.scope !== scope) continue;
    const match = entry.savedId
      ? items.find((item) => item.id === entry.savedId)
      : items.find((item) => !claimed.has(item.id) && !entry.known.has(item.id) && item.title.trim() === entry.title.trim());
    if (match && !claimed.has(match.id)) {
      claimed.add(match.id);
      continue;
    }
    out.push(entry);
  }
  return out;
}

function scheduleTick(delay: number) {
  const at = Date.now() + Math.max(0, delay);
  if (tickTimer !== null && at >= tickAt) return;
  if (tickTimer !== null) clearTimeout(tickTimer);
  tickAt = at;
  tickTimer = setTimeout(tickPendingCreates, Math.max(0, delay));
}

function firstOf<T>(set: Set<T> | undefined): T | undefined {
  return set ? set.values().next().value : undefined;
}

// Decides every row's fate now: resolved and dropped rows go, rows due to ask ask their scope (a scope
// that's no longer on screen can't: its rows go), and the next check is scheduled.
export function tickPendingCreates() {
  if (tickTimer !== null) clearTimeout(tickTimer);
  tickTimer = null;
  tickAt = Number.POSITIVE_INFINITY;
  const now = Date.now();
  const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
  const kept: PendingCreate[] = [];
  const asks: (() => void)[] = [];
  const dropped: PendingCreate[] = [];
  let changed = false;
  let next = Number.POSITIVE_INFINITY;
  const claimed = new Map<string, PendingCreate[]>();
  for (const entry of entries) {
    const view = committed.get(entry.scope);
    const items = view?.items ?? latest.get(entry.scope) ?? [];
    // One saved row resolves one pending row (unresolvedPendingCreates' rule).
    const open = claimed.get(entry.scope) ?? unresolvedPendingCreates(entry.scope, items, entries);
    claimed.set(entry.scope, open);
    let fate = open.includes(entry) ? pendingCreateFate(entry, items, view?.copy, now, view?.startedAt) : "resolved";
    if (fate === "resolved" && open.includes(entry)) fate = "show";
    if (fate === "ask" && hidden) {
      // A hidden tab doesn't refresh: wait until it's visible instead of using up the asks.
      fate = "show";
      next = Math.min(next, now + 1000);
    }
    if (fate === "ask") {
      const ask = firstOf(askers.get(entry.scope));
      if (!ask) fate = "drop";
      else {
        changed = true;
        const asked = { ...entry, askedAt: now, copyAtAsk: view?.copy, asks: (entry.asks ?? 0) + 1 };
        asks.push(ask);
        kept.push(asked);
        next = Math.min(next, nextDeadline(asked));
        continue;
      }
    }
    if (fate === "wait") {
      // An early copy: the next one decides (askedAt stays, so the retry timer still runs).
      changed = true;
      const waiting = { ...entry, copyAtAsk: view?.copy };
      kept.push(waiting);
      next = Math.min(next, nextDeadline(waiting));
      continue;
    }
    if (fate === "resolved" || fate === "drop") {
      changed = true;
      if (fate === "drop" && (entry.savedAt ?? null) !== null) dropped.push(entry);
      continue;
    }
    kept.push(entry);
    next = Math.min(next, nextDeadline(entry));
  }
  if (changed) {
    entries = kept;
    emit();
  }
  for (const ask of asks) ask();
  for (const entry of dropped) for (const listener of hiddenListeners.get(entry.scope) ?? []) listener(entry);
  if (entries.length > 0 && Number.isFinite(next)) scheduleTick(next - now);
}

function update(key: string, change: (entry: PendingCreate) => PendingCreate | null) {
  const entry = entries.find((e) => e.key === key);
  if (!entry) return;
  const next = change(entry);
  entries = next ? entries.map((e) => (e === entry ? next : e)) : entries.filter((e) => e !== entry);
  emit();
}

export type PendingHandle = {
  key: string;
  // The save answered: with the new row's id (it goes once the list shows it), or refused (it goes now).
  settle: (result: { savedId?: string | null; failed?: boolean }) => void;
};

export function addPendingCreate(
  scope: string,
  title: string,
  meta?: Record<string, unknown>,
  items: readonly Item[] = latest.get(scope) ?? [],
): PendingHandle {
  const entry: PendingCreate = {
    key: `${PENDING_CREATE_PREFIX}${Math.random().toString(36).slice(2)}`,
    scope,
    title,
    known: new Set(items.map((i) => i.id)),
    savedId: null,
    addedAt: Date.now(),
    meta,
    savedAt: null,
    askedAt: null,
    asks: 0,
  };
  entries = [...entries, entry];
  emit();
  scheduleTick(PENDING_MAX_MS);
  return {
    key: entry.key,
    settle({ savedId, failed }) {
      if (failed) {
        update(entry.key, () => null);
        return;
      }
      update(entry.key, (current) => ({
        ...current,
        savedId: savedId ?? current.savedId,
        savedAt: Date.now(),
        copyAtSettle: committed.get(scope)?.copy,
      }));
      scheduleTick(PENDING_FIRST_ASK_MS);
    },
  };
}

// Runs a create with a pending row shown meanwhile. `save` returns the action's result; its `taskId`
// (when given) is the new row's id.
export async function withPendingCreate<R extends { error?: string; taskId?: string | null } | void>(
  scope: string,
  title: string,
  save: () => Promise<R>,
  meta?: Record<string, unknown>,
): Promise<R> {
  const handle = addPendingCreate(scope, title, meta);
  try {
    const result = await save();
    handle.settle(result && result.error ? { failed: true } : { savedId: result ? (result.taskId ?? null) : null });
    return result;
  } catch (error) {
    handle.settle({ failed: true });
    throw error;
  }
}

// A scope's committed list and the token of the server copy it came from (a new token = a new server
// render or fetch, never an optimistic change). A new copy is checked against the rows at once.
export function notePendingScope(scope: string, items: readonly Item[], copy: unknown, startedAt?: number) {
  const before = committed.get(scope);
  committed.set(scope, { items, copy, startedAt });
  if (before && before.copy === copy && before.items === items) return;
  if (entries.some((e) => e.scope === scope)) scheduleTick(0);
}

function addTo<T>(map: Map<string, Set<T>>, scope: string, value: T): () => void {
  const set = map.get(scope) ?? new Set<T>();
  set.add(value);
  map.set(scope, set);
  return () => {
    set.delete(value);
    if (set.size === 0 && map.get(scope) === set) map.delete(scope);
  };
}

// How the scope gets a fresh server copy while it's on screen. Returns the unregister function.
export function registerPendingAsker(scope: string, ask: () => void): () => void {
  return addTo(askers, scope, ask);
}

// Called with each saved row that goes without ever showing (the view hides it).
export function onPendingHidden(scope: string, listener: (entry: PendingCreate) => void): () => void {
  return addTo(hiddenListeners, scope, listener);
}

// Review fix F24: whether a saved row that never showed in its own scope is on the page anyway, elsewhere
// (an automation moved the new task to another section). `rows`: every row of the page's server copy (any
// section). Then the row goes quietly: the view doesn't hide it, so "the filters hide it" would be wrong.
export function pendingShownElsewhere(entry: Pick<PendingCreate, "savedId">, rows: unknown): boolean {
  if (!entry.savedId || !Array.isArray(rows)) return false;
  return rows.some((row) => !!row && typeof row === "object" && (row as { id?: unknown }).id === entry.savedId);
}

export type PendingCreatesOptions = {
  // The server copy the list came from: a value that changes only when a new server render or fetch
  // arrives (an RSC prop's identity, a loadedAt). Defaults to the list itself.
  serverCopy?: unknown;
  // When (Date.now()) the request that produced serverCopy went out, when the scope knows (Codex F4).
  serverCopyStartedAt?: number;
  // How to get a fresh copy (default: one page refresh once the person's own writes are done).
  ask?: () => void;
  // A saved row went without the list ever showing it.
  onHidden?: (entry: PendingCreate) => void;
};

const refreshPage = () => requestLiveRefresh("defer");

// The scope's pending rows still waiting for the list (and the list remembered, so the next add knows
// which ids are old). Resolved ones are dropped from the store.
export function usePendingCreates(scope: string, items: readonly Item[], options: PendingCreatesOptions = {}): PendingCreate[] {
  const all = useSyncExternalStore(subscribe, snapshot, () => empty);
  latest.set(scope, items);
  const copy = options.serverCopy !== undefined ? options.serverCopy : items;
  const askRef = useRef(options.ask);
  const hiddenRef = useRef(options.onHidden);
  useEffect(() => {
    askRef.current = options.ask;
    hiddenRef.current = options.onHidden;
  });
  useEffect(() => registerPendingAsker(scope, () => (askRef.current ?? refreshPage)()), [scope]);
  useEffect(() => onPendingHidden(scope, (entry) => hiddenRef.current?.(entry)), [scope]);
  const copyStartedAt = options.serverCopyStartedAt;
  useEffect(() => {
    notePendingScope(scope, items, copy, copyStartedAt);
  }, [scope, items, copy, copyStartedAt]);
  const open = unresolvedPendingCreates(scope, items, all);
  const resolved = all.filter((e) => e.scope === scope && !open.includes(e));
  useEffect(() => {
    if (resolved.length === 0) return;
    entries = entries.filter((e) => !resolved.includes(e));
    emit();
  });
  return open;
}

export function pendingCreatesSnapshot(): readonly PendingCreate[] {
  return entries;
}

export function resetPendingCreatesForTests() {
  entries = [];
  latest.clear();
  committed.clear();
  askers.clear();
  hiddenListeners.clear();
  if (tickTimer !== null) clearTimeout(tickTimer);
  tickTimer = null;
  tickAt = Number.POSITIVE_INFINITY;
  emit();
}
