"use client";

import { useId, useState } from "react";
import { Hash, Lock } from "lucide-react";
import { useConfirm } from "@/components/confirm";
import { useNotify, useServerAction } from "@/components/toast";
import { SmartPicker } from "@/components/smart-picker";
import { PanelSwitch } from "@/components/project/customize/ui";
import type { SlackSettings } from "@alhc/core/slack";
import {
  SLACK_ACTIVITY_EVENTS,
  SLACK_ACTIVITY_LABELS,
  slackChannelExposure,
  slackChannelNameFrom,
  slackChannelNameProblem,
  type ProjectSlackChannel,
  type SlackActivityEvent,
} from "@alhc/core/slack-channels";
import {
  createProjectSlackChannel,
  linkProjectSlackChannel,
  unlinkProjectSlackChannel,
  updateProjectSlackActivity,
} from "@/lib/actions/slack-channels";

// Dec 3 batch 47 (note 16, outbound): the project's own Slack channel. The project's Owners make a channel
// for it (or connect one the workspace's app already sees); the project's activity then posts there, one
// thread per task. Settings → Integrations is for Owners only, so nothing here is read-only.
export function ProjectSlackChannelSetting({
  projectId,
  projectName,
  projectVisibility,
  slack,
  initial,
}: {
  projectId: string;
  projectName: string;
  projectVisibility: string | null;
  slack: SlackSettings;
  initial: ProjectSlackChannel | null;
}) {
  const [channel, setChannel] = useState(initial);
  return (
    <section className="rounded-lg border border-zinc-200 p-5" aria-labelledby="project-slack-channel-heading">
      <h2 id="project-slack-channel-heading" className="text-sm font-semibold text-zinc-900">
        Project channel
      </h2>
      <p className="mt-1 text-sm text-zinc-600">
        Post this project’s activity to its own Slack channel: new tasks, assignments, completions, comments,
        approvals, and due dates. Each task gets one thread, and every post links back to the task.
      </p>
      {channel ? (
        <LinkedChannel projectId={projectId} projectVisibility={projectVisibility} channel={channel} onChange={setChannel} />
      ) : !slack.connected ? (
        <p className="mt-3 rounded-md bg-zinc-50 px-3 py-2 text-sm text-zinc-600">
          Slack isn’t connected yet. A workspace admin connects it once in Admin console → Integrations.
        </p>
      ) : (
        <ChooseChannel projectId={projectId} projectName={projectName} slack={slack} onLinked={setChannel} />
      )}
    </section>
  );
}

function ChooseChannel({
  projectId,
  projectName,
  slack,
  onLinked,
}: {
  projectId: string;
  projectName: string;
  slack: SlackSettings;
  onLinked: (channel: ProjectSlackChannel) => void;
}) {
  const [pending, run] = useServerAction();
  const notify = useNotify();
  const [name, setName] = useState(() => slackChannelNameFrom(projectName));
  const [isPrivate, setIsPrivate] = useState(false);
  const [existing, setExisting] = useState("");
  const [touched, setTouched] = useState(false);
  const ids = useId();
  const problem = slackChannelNameProblem(name);
  // A private channel the app makes has only the app in it until someone is invited, so the app invites
  // the person making it: that needs their own Slack link.
  const canMakePrivate = Boolean(slack.me && !slack.me.broken);
  const options = slack.destinations
    .filter((d) => d.kind === "channel")
    .map((d) => ({
      value: d.id,
      label: `#${d.name}`,
      description: d.isPrivate ? "Private channel" : undefined,
      icon: d.isPrivate ? <Lock className="size-3.5 text-zinc-400" aria-hidden /> : <Hash className="size-3.5 text-zinc-400" aria-hidden />,
    }));

  const create = () => {
    setTouched(true);
    if (problem) return;
    run(async () => {
      const result = await createProjectSlackChannel(projectId, name, isPrivate && canMakePrivate);
      if (result.channel) {
        onLinked(result.channel);
        notify(result.warning ?? `Made #${result.channel.channel.name}. Project activity posts there now.`);
      }
      return result;
    });
  };
  const link = () => {
    if (!existing) return;
    run(async () => {
      const result = await linkProjectSlackChannel(projectId, existing);
      if (result.channel) {
        onLinked(result.channel);
        notify(`Project activity posts to #${result.channel.channel.name} now.`);
      }
      return result;
    });
  };

  return (
    <div className="mt-4 grid gap-4 sm:grid-cols-2">
      <form
        className="rounded-md border border-zinc-200 p-4"
        aria-labelledby={`${ids}-new`}
        onSubmit={(e) => {
          e.preventDefault();
          create();
        }}
      >
        <h3 id={`${ids}-new`} className="text-sm font-medium text-zinc-900">
          Make a new channel
        </h3>
        <label htmlFor={`${ids}-name`} className="mt-2 block text-xs text-zinc-600">
          Channel name
        </label>
        <div className="mt-1 flex items-center gap-1">
          <span className="text-sm text-zinc-400" aria-hidden>
            #
          </span>
          <input
            id={`${ids}-name`}
            className="field h-auto min-w-0 flex-1 py-1.5"
            value={name}
            maxLength={80}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={touched && problem ? true : undefined}
            aria-describedby={touched && problem ? `${ids}-problem` : undefined}
            onChange={(e) => setName(e.target.value.toLowerCase().replace(/\s+/g, "-"))}
          />
        </div>
        {touched && problem ? (
          <p id={`${ids}-problem`} className="mt-1 text-xs text-red-700">
            {problem}
          </p>
        ) : null}
        <label className="mt-3 flex items-center gap-2 text-sm text-zinc-700">
          <input
            type="checkbox"
            className="size-4"
            checked={isPrivate && canMakePrivate}
            disabled={!canMakePrivate}
            aria-describedby={`${ids}-private`}
            onChange={(e) => setIsPrivate(e.target.checked)}
          />
          Private channel
        </label>
        <p id={`${ids}-private`} className="mt-1 text-xs text-zinc-500" data-private-note>
          {canMakePrivate
            ? "Only people invited can see a private channel. The app adds you; invite others in Slack."
            : "To make a private channel, link your Slack account first (Settings → Notifications). The app adds you to it."}
        </p>
        <button type="submit" className="btn-primary mt-3" disabled={pending}>
          Make channel
        </button>
      </form>

      <div className="rounded-md border border-zinc-200 p-4" role="group" aria-labelledby={`${ids}-existing`}>
        <h3 id={`${ids}-existing`} className="text-sm font-medium text-zinc-900">
          Use a channel you have
        </h3>
        {options.length === 0 ? (
          <p className="mt-2 text-xs text-zinc-600">
            The Slack app doesn’t see any channels yet. A workspace admin can refresh them in Admin console → Integrations.
          </p>
        ) : (
          <>
            <p className="mt-2 text-xs text-zinc-600">
              Public channels, and private ones the app was invited to (/invite @ALHC Projects).
            </p>
            <div className="mt-2">
              <SmartPicker
                id={`${ids}-picker`}
                label="Slack channel"
                value={existing}
                searchable
                placeholder="Choose a channel"
                className="w-full"
                options={options}
                onChange={setExisting}
                disabled={pending}
              />
            </div>
            <button type="button" className="btn-secondary mt-3" disabled={pending || !existing} onClick={link}>
              Use this channel
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function LinkedChannel({
  projectId,
  projectVisibility,
  channel,
  onChange,
}: {
  projectId: string;
  projectVisibility: string | null;
  channel: ProjectSlackChannel;
  onChange: (channel: ProjectSlackChannel | null) => void;
}) {
  const [pending, run] = useServerAction();
  const confirm = useConfirm();
  const ids = useId();
  const name = `#${channel.channel.name}`;
  const exposure = slackChannelExposure({ visibility: projectVisibility }, { name: channel.channel.name, isPrivate: channel.channel.isPrivate });

  // Optimistic: the switch moves at once and goes back if the save is refused.
  const save = (next: { events?: SlackActivityEvent[]; threaded?: boolean }) => {
    const previous = channel;
    onChange({ ...channel, ...next });
    run(async () => {
      const result = await updateProjectSlackActivity(projectId, next);
      if (result.error) onChange(previous);
      else if (result.channel) onChange(result.channel);
      return result;
    });
  };
  const toggle = (event: SlackActivityEvent, on: boolean) => {
    const events = SLACK_ACTIVITY_EVENTS.filter((e) => (e === event ? on : channel.events.includes(e)));
    save({ events });
  };
  const unlink = async () => {
    const ok = await confirm({
      title: `Stop posting to ${name}?`,
      message: "The channel and its threads stay in Slack. You can connect a channel again any time.",
      confirmLabel: "Stop posting",
      tone: "danger",
    });
    if (!ok) return;
    run(async () => {
      const result = await unlinkProjectSlackChannel(projectId);
      if (!result.error) onChange(null);
      return result;
    });
  };

  return (
    <div className="mt-4 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 rounded-md bg-zinc-100 px-2 py-1 text-sm font-medium text-zinc-900">
          {channel.channel.isPrivate ? <Lock className="size-3.5 text-zinc-500" aria-hidden /> : <Hash className="size-3.5 text-zinc-500" aria-hidden />}
          {channel.channel.name}
          {channel.channel.isPrivate ? <span className="sr-only"> (private channel)</span> : null}
        </span>
        <button type="button" className="btn-ghost text-zinc-600" disabled={pending} onClick={unlink}>
          Stop posting
        </button>
      </div>
      {!channel.connected ? (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Slack is disconnected. Posts wait until a workspace admin connects it again in Admin console → Integrations.
        </p>
      ) : null}
      {exposure ? <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">{exposure}</p> : null}
      <fieldset>
        <legend className="text-xs font-medium uppercase tracking-wide text-zinc-500">Post when</legend>
        <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
          {SLACK_ACTIVITY_EVENTS.map((event) => (
            <li key={event}>
              <label className="flex items-center gap-2 text-sm text-zinc-700">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={channel.events.includes(event)}
                  disabled={pending}
                  onChange={(e) => toggle(event, e.target.checked)}
                />
                {SLACK_ACTIVITY_LABELS[event]}
              </label>
            </li>
          ))}
        </ul>
        {channel.events.length === 0 ? (
          <p className="mt-2 text-xs text-zinc-500">Nothing is posted while every box is off.</p>
        ) : null}
      </fieldset>
      <div className="flex items-start gap-3">
        <PanelSwitch
          checked={channel.threaded}
          onChange={(threaded) => save({ threaded })}
          label="One thread per task"
          disabled={pending}
          describedBy={`${ids}-thread`}
        />
        <div>
          <p className="text-sm text-zinc-800">One thread per task</p>
          <p id={`${ids}-thread`} className="text-xs text-zinc-500">
            The first post about a task is a card; later posts reply in its thread. Off: every post is its own message.
          </p>
        </div>
      </div>
    </div>
  );
}
