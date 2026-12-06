"use client";

import Link from "next/link";
import { useState } from "react";
import { BellOff, Check, CircleAlert } from "lucide-react";
import { useServerAction } from "@/components/toast";
import { muteFromLink, unmuteNotifications } from "@/lib/actions/notifications";
import { muteToastText, type MuteScope, type MuteTarget } from "@alhc/core/notification-mutes";
import { settingsHref } from "@alhc/core/shell";

const CARD =
  "flex w-full max-w-md flex-col items-center rounded-xl border border-zinc-200 bg-white px-6 py-10 text-center shadow-sm";

function Frame({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-1 items-start justify-center px-gutter py-16">{children}</div>;
}

// Dec 3 batch 47 (note 12): the email mute link's confirm page. The scope from the link is picked; the other one
// (task ↔ project) is one click away. Only the button changes anything; Undo turns it back on.
export function MuteConfirm({
  token,
  initialScope,
  task,
  project,
  muted,
}: {
  token: string;
  initialScope: MuteScope;
  task: MuteTarget | null;
  project: MuteTarget | null;
  muted: { task: boolean; project: boolean };
}) {
  const [pending, run] = useServerAction();
  const [scope, setScope] = useState<MuteScope>(initialScope);
  // What this page turned off (with Undo), or what was already off.
  const [done, setDone] = useState<{ scope: MuteScope; muteId: string | null; name: string | null } | null>(null);
  const target = scope === "task" ? task : project;
  const alreadyOff = scope === "task" ? muted.task : muted.project;

  function turnOff() {
    void run(async () => {
      const result = await muteFromLink(token, scope);
      if (!result.error && result.muteId) {
        setDone({ scope, muteId: result.created ? result.muteId : null, name: result.name ?? target?.name ?? null });
      }
      return result;
    });
  }

  function undo() {
    const muteId = done?.muteId;
    if (!muteId) return;
    void run(async () => {
      const result = await unmuteNotifications(muteId);
      if (!result.error) setDone(null);
      return result;
    });
  }

  if (done) {
    return (
      <Frame>
        <div className={CARD} data-mute-done="">
          <span aria-hidden className="flex size-12 items-center justify-center rounded-full bg-green-50 text-green-700">
            <Check className="size-6" />
          </span>
          <h1 className="mt-4 text-lg font-semibold text-zinc-900" role="status">
            {muteToastText(done.scope, done.name)}
          </h1>
          <p className="mt-2 text-sm text-zinc-600">
            You won’t get notifications about it in your Inbox, by email, or anywhere else. Turn it back on any time in
            Notification settings.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            {done.muteId ? (
              <button type="button" onClick={undo} disabled={pending} className="btn-secondary h-9 px-4">
                Undo
              </button>
            ) : null}
            <Link href={settingsHref("notifications")} className="btn-primary h-9 px-4">
              Notification settings
            </Link>
          </div>
        </div>
      </Frame>
    );
  }

  return (
    <Frame>
      <div className={CARD}>
        <span aria-hidden className="flex size-12 items-center justify-center rounded-full bg-zinc-100 text-zinc-500">
          <BellOff className="size-6" />
        </span>
        <h1 className="mt-4 text-lg font-semibold text-zinc-900">
          {scope === "task" ? "Turn off notifications for this task?" : "Turn off notifications for this project?"}
        </h1>
        <p className="mt-2 break-words text-sm font-medium text-zinc-800">
          {target ? (scope === "task" ? `“${target.name}”` : `Project “${target.name}”`) : null}
        </p>
        <p className="mt-2 text-sm text-zinc-600">
          {scope === "task"
            ? "You won’t hear about it or its subtasks: no Inbox items, emails, or other notifications."
            : "You won’t hear about any task in it: no Inbox items, emails, or other notifications."}
        </p>
        {task && project ? (
          <fieldset className="mt-4 w-full text-left">
            <legend className="sr-only">What to turn off</legend>
            {(
              [
                ["task", `Just this task`],
                ["project", `Everything in “${project.name}”`],
              ] as const
            ).map(([value, label]) => (
              <label
                key={value}
                className={`mt-1.5 flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm ${
                  scope === value ? "border-accent-400 bg-accent-50 text-zinc-900" : "border-zinc-200 text-zinc-700"
                }`}
              >
                <input
                  type="radio"
                  name="mute-scope"
                  value={value}
                  checked={scope === value}
                  onChange={() => setScope(value)}
                  className="accent-accent-600"
                />
                <span className="min-w-0 truncate">{label}</span>
              </label>
            ))}
          </fieldset>
        ) : null}
        {alreadyOff ? (
          <p className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-green-50 px-3 py-1.5 text-sm font-medium text-green-800">
            <Check className="size-4" aria-hidden />
            Already turned off
          </p>
        ) : (
          <button type="button" onClick={turnOff} disabled={pending} autoFocus className="btn-primary mt-5 h-9 px-4">
            {pending ? "Turning off…" : "Turn off notifications"}
          </button>
        )}
        <Link href={settingsHref("notifications")} className="mt-6 text-sm text-accent-700 hover:underline">
          Notification settings
        </Link>
      </div>
    </Frame>
  );
}

const PROBLEMS: Record<string, { title: string; text: (email: string | null) => string }> = {
  expired: {
    title: "This link expired",
    text: () => "Mute links in emails work for 7 days. You can turn off a task or project from Notification settings or your Inbox.",
  },
  other_person: {
    title: "This link is for someone else’s email",
    text: (email) =>
      `${email ? `You’re signed in as ${email}. ` : ""}Open the link from your own email, or change your own notifications in Notification settings.`,
  },
  no_access: {
    title: "Nothing to turn off",
    text: () => "You can’t open this task or project any more, so it won’t notify you.",
  },
  unknown: {
    title: "This link doesn’t work",
    text: () => "It may have been copied only in part. You can turn off a task or project from Notification settings or your Inbox.",
  },
};

export function MuteLinkProblem({ status, email }: { status: string; email: string | null }) {
  const problem = PROBLEMS[status] ?? PROBLEMS.unknown;
  return (
    <Frame>
      <div className={CARD} data-mute-problem={status}>
        <span aria-hidden className="flex size-12 items-center justify-center rounded-full bg-zinc-100 text-zinc-500">
          <CircleAlert className="size-6" />
        </span>
        <h1 className="mt-4 text-lg font-semibold text-zinc-900">{problem.title}</h1>
        <p className="mt-2 text-sm text-zinc-600">{problem.text(email)}</p>
        <Link href={settingsHref("notifications")} className="btn-primary mt-5 h-9 px-4">
          Open Notification settings
        </Link>
      </div>
    </Frame>
  );
}
