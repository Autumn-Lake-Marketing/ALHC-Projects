"use client";

import { useOptimistic, useState } from "react";
import { Bell, ChevronRight, X } from "lucide-react";
import { SmartPicker } from "@/components/smart-picker";
import { useServerAction } from "@/components/toast";
import { changeTaskReminders } from "@/lib/actions/tasks";
import type { TaskDetail } from "@alhc/core/api/task-pane/model";
import {
  MAX_REMINDERS,
  REMINDER_PRESETS,
  applyReminderChange,
  REMINDER_UNITS,
  customToMinutes,
  isPresetReminder,
  reminderLabel,
  remindersSummary,
  type ReminderChange,
  type ReminderUnit,
  type TaskReminderInput,
} from "@alhc/core/task-reminders";

const inputsOf = (task: Pick<TaskDetail, "reminders">): TaskReminderInput[] =>
  (task.reminders ?? []).map((r) => ({ offsetMinutes: r.offsetMinutes, notifyFollowers: r.notifyFollowers }));

// Dec 3 batch 47 (note 14): Reminders, in the due date picker under Repeats. Several per task (presets or
// custom), to the assignee (followers when ticked), through the Inbox and email / Slack as each person's
// Settings → Notifications say. Collapsed to a summary until opened; Esc closes the picker (Popover).
export function TaskReminders({ task, canEdit = true }: { task: TaskDetail; canEdit?: boolean }) {
  const [open, setOpen] = useState(false);
  const saved = inputsOf(task);
  return (
    <div className="border-t border-zinc-100 pt-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-sm hover:bg-zinc-50"
      >
        <Bell className="size-4 shrink-0 text-zinc-500" aria-hidden />
        <span className="text-zinc-700">Reminders</span>
        <span className="min-w-0 flex-1 truncate text-right text-xs text-zinc-500">{remindersSummary(saved)}</span>
        <ChevronRight className={`size-3.5 shrink-0 text-zinc-400 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
      </button>
      {open ? (
        <RemindersEditor task={task} saved={saved} canEdit={canEdit} />
      ) : null}
    </div>
  );
}

export function RemindersEditor({
  task,
  saved,
  canEdit,
}: {
  task: Pick<TaskDetail, "id" | "dueOn" | "dueAt">;
  saved: TaskReminderInput[];
  canEdit: boolean;
}) {
  const [, run] = useServerAction();
  // Review F13: the list as the server last told us (the task's copy, or a save's answer, whichever is newer),
  // with this editor's changes still on their way drawn over it. Each change goes to the server on its own and
  // is applied there to the current list, so a reminder added meanwhile (here or in another tab) is kept.
  const savedKey = JSON.stringify(saved);
  const [known, setKnown] = useState({ key: savedKey, list: saved });
  if (known.key !== savedKey) setKnown({ key: savedKey, list: saved });
  const [list, addChange] = useOptimistic(known.list, applyReminderChange);
  const [amount, setAmount] = useState("3");
  const [unit, setUnit] = useState<ReminderUnit>("hours");
  const [note, setNote] = useState<string | null>(null);
  const hasDue = Boolean(task.dueOn || task.dueAt);
  const followers = list.some((r) => r.notifyFollowers);
  const disabled = !canEdit || !hasDue;

  function save(change: ReminderChange) {
    setNote(null);
    void run(
      async () => {
        const result = await changeTaskReminders(task.id, change);
        if (result.reminders) {
          const list = result.reminders.map((r) => ({ offsetMinutes: r.offsetMinutes, notifyFollowers: r.notifyFollowers }));
          setKnown((k) => ({ key: k.key, list }));
        }
        return result;
      },
      () => addChange(change),
    );
  }

  const toggle = (minutes: number) =>
    save(
      list.some((r) => r.offsetMinutes === minutes)
        ? { kind: "remove", offsetMinutes: minutes }
        : { kind: "add", offsetMinutes: minutes, notifyFollowers: followers },
    );

  function addCustom() {
    const minutes = customToMinutes(Number(amount), unit);
    if (minutes === null) {
      setNote("Pick a whole number, up to 30 days before.");
      return;
    }
    if (list.some((r) => r.offsetMinutes === minutes)) {
      setNote("That reminder is already set.");
      return;
    }
    if (list.length >= MAX_REMINDERS) {
      setNote(`A task can have at most ${MAX_REMINDERS} reminders.`);
      return;
    }
    toggle(minutes);
  }

  const customs = list.filter((r) => !isPresetReminder(r.offsetMinutes));

  return (
    <div className="mt-1.5 flex flex-col gap-1.5 px-1 text-sm text-zinc-700" data-task-reminders>
      {!hasDue ? (
        <p className="text-xs text-zinc-500">Set a due date to use reminders.</p>
      ) : task.dueAt ? null : (
        <p className="text-xs text-zinc-500">No time is set, so reminders count back from 9:00 AM in each person’s time zone.</p>
      )}
      <fieldset disabled={disabled} className="flex flex-col gap-0.5">
        <legend className="sr-only">Remind before the due time</legend>
        {REMINDER_PRESETS.map((p) => {
          const on = list.some((r) => r.offsetMinutes === p.minutes);
          return (
            <label key={p.key} className="flex min-h-7 cursor-pointer items-center gap-2 rounded px-1 hover:bg-zinc-50">
              <input
                type="checkbox"
                className="size-3.5 accent-accent-600"
                checked={on}
                onChange={() => {
                  if (!on && list.length >= MAX_REMINDERS) {
                    setNote(`A task can have at most ${MAX_REMINDERS} reminders.`);
                    return;
                  }
                  toggle(p.minutes);
                }}
              />
              {p.label}
            </label>
          );
        })}
        {customs.map((r) => (
          <div key={r.offsetMinutes} className="flex min-h-7 items-center gap-2 rounded px-1">
            <Bell className="size-3.5 text-zinc-400" aria-hidden />
            <span className="flex-1">{reminderLabel(r.offsetMinutes)}</span>
            {canEdit ? (
              <button
                type="button"
                className="btn-icon size-6"
                aria-label={`Remove reminder ${reminderLabel(r.offsetMinutes)}`}
                data-tooltip="Remove"
                onClick={() => toggle(r.offsetMinutes)}
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>
        ))}
        {canEdit ? (
          <div className="flex items-center gap-1.5 pt-1">
            <label htmlFor={`reminder-amount-${task.id}`} className="sr-only">
              Custom reminder amount
            </label>
            <input
              id={`reminder-amount-${task.id}`}
              type="number"
              min={0}
              inputMode="numeric"
              className="control h-7 w-14"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addCustom();
                }
              }}
            />
            <SmartPicker
              label="Unit"
              value={unit}
              onChange={(v) => setUnit(v as ReminderUnit)}
              options={REMINDER_UNITS.map((u) => ({ value: u.value, label: `${u.label} before` }))}
              className="h-7 min-w-0 flex-1"
              panelWidth={180}
            />
            <button type="button" className="btn-secondary h-7 px-2" onClick={addCustom}>
              Add
            </button>
          </div>
        ) : null}
        <label className="mt-1 flex min-h-7 cursor-pointer items-center gap-2 rounded px-1 hover:bg-zinc-50">
          <input
            type="checkbox"
            className="size-3.5 accent-accent-600"
            checked={followers}
            disabled={!list.length}
            onChange={(e) => save({ kind: "followers", notifyFollowers: e.target.checked })}
          />
          Also remind followers
        </label>
      </fieldset>
      <p className="text-xs text-zinc-500">The assignee is reminded. Settings → Notifications chooses Inbox or email.</p>
      {note ? (
        <p role="status" className="text-xs text-red-600">
          {note}
        </p>
      ) : null}
    </div>
  );
}
