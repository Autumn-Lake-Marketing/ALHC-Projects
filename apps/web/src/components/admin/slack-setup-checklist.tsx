"use client";

import { useState } from "react";
import { Check, CircleDashed, Copy, ExternalLink, HelpCircle, Info } from "lucide-react";
import { useNotify } from "@/components/toast";
import { Timestamp } from "@/components/timestamp";
import {
  slackAppManifest,
  slackSetupChecklist,
  type SlackSettings,
  type SlackSetupItem,
  type SlackSetupState,
} from "@alhc/core/slack";

// Dec 3 batch 47: Admin console → Integrations → "Slack setup". What the workspace's Slack app still needs
// for personal links, DMs, and replies from Slack: connected, every scope (from the token's own scopes
// Slack reported, and any a later call said were missing), the signing secret on the server, the request
// URLs to paste into Slack, and how many people linked their Slack. Read-only: each line says what to do.
export function SlackSetupChecklist({
  settings,
  origin,
  signingSecretSet,
}: {
  settings: SlackSettings;
  origin: string | null;
  signingSecretSet: boolean;
}) {
  const items = slackSetupChecklist(settings, { signingSecretSet, origin });
  const todo = items.filter((i) => i.state === "todo").length;
  return (
    <section className="rounded-lg border border-zinc-200" aria-labelledby="slack-setup-heading">
      <div className="flex items-start gap-3 border-b border-zinc-200 px-5 py-4">
        <div className="min-w-0 flex-1">
          <h2 id="slack-setup-heading" className="text-sm font-semibold text-zinc-900">
            Slack setup
          </h2>
          <p className="mt-1 text-sm text-zinc-600">
            What people need so they can link their own Slack and get updates there.
          </p>
        </div>
        {todo ? (
          <span className="chip bg-amber-50 text-amber-800">{todo} to do</span>
        ) : (
          <span className="chip bg-green-50 text-green-700">Ready</span>
        )}
      </div>
      <ul className="divide-y divide-zinc-100">
        {items.map((item) => (
          <SetupRow key={item.key} item={item} settings={settings} origin={origin} signingSecretSet={signingSecretSet} />
        ))}
      </ul>
      <p className="border-t border-zinc-100 px-5 py-3 text-xs text-zinc-500">
        After adding scopes, reinstall the app from its OAuth &amp; Permissions page (Slack asks you to allow it again), then
        choose Refresh channels here. The token usually stays the same; if Slack shows a new one, disconnect and paste it.
      </p>
    </section>
  );
}

const STATE_LABEL: Record<SlackSetupState, string> = { done: "Done", todo: "Needs setup", unknown: "Not checked", info: "" };

function StateIcon({ state }: { state: SlackSetupState }) {
  if (state === "done") return <Check className="size-4 text-green-600" aria-hidden />;
  if (state === "todo") return <CircleDashed className="size-4 text-amber-600" aria-hidden />;
  if (state === "unknown") return <HelpCircle className="size-4 text-zinc-400" aria-hidden />;
  return <Info className="size-4 text-zinc-400" aria-hidden />;
}

function SetupRow({
  item,
  settings,
  origin,
  signingSecretSet,
}: {
  item: SlackSetupItem;
  settings: SlackSettings;
  origin: string | null;
  signingSecretSet: boolean;
}) {
  return (
    <li className="flex gap-3 px-5 py-3" data-setup-item={item.key} data-state={item.state}>
      <span className="mt-0.5 shrink-0">
        <StateIcon state={item.state} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-zinc-900">
          {item.label}
          {STATE_LABEL[item.state] ? <span className="sr-only">: {STATE_LABEL[item.state]}</span> : null}
        </p>
        <p className="mt-0.5 text-xs text-zinc-600">{item.detail}</p>
        {item.missing?.length ? (
          <div className="mt-2 space-y-2">
            <ul className="flex flex-wrap gap-1.5" aria-label="Scopes to add">
              {item.missing.map((scope) => (
                <li key={scope} className="chip font-mono text-xs">
                  {scope}
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              <a
                href="https://api.slack.com/apps"
                target="_blank"
                rel="noreferrer"
                className="btn-secondary"
              >
                Open your Slack apps <ExternalLink className="size-3" aria-hidden />
              </a>
              <CopyButton
                label="Copy the new manifest"
                done="Manifest copied. Paste it on the app’s App Manifest page."
                text={JSON.stringify(slackAppManifest(undefined, { origin, events: signingSecretSet }), null, 2)}
              />
            </div>
          </div>
        ) : null}
        {item.urls?.length ? (
          <dl className="mt-2 space-y-2">
            {item.urls.map((u) => (
              <div key={u.url} className="min-w-0">
                <dt className="text-xs text-zinc-500">{u.label}</dt>
                <dd className="mt-0.5 flex min-w-0 items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded bg-zinc-50 px-2 py-1 text-xs text-zinc-800" title={u.url}>
                    {u.url}
                  </code>
                  <CopyButton icon label={`Copy ${u.label}`} done="Copied" text={u.url} />
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        {item.key === "people" && settings.lastEventAt ? (
          <p className="mt-0.5 text-xs text-zinc-500">
            Last message from Slack <Timestamp iso={settings.lastEventAt} />.
          </p>
        ) : null}
      </div>
    </li>
  );
}

function CopyButton({ text, label, done, icon }: { text: string; label: string; done: string; icon?: boolean }) {
  const notify = useNotify();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      notify(done);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      notify("Couldn’t copy. Select the text and copy it instead.");
    }
  };
  if (icon) {
    return (
      <button type="button" onClick={copy} aria-label={label} data-tooltip={label} className="btn-icon shrink-0">
        {copied ? <Check className="size-4 text-green-600" /> : <Copy className="size-4" />}
      </button>
    );
  }
  return (
    <button type="button" onClick={copy} className="btn-secondary">
      <Copy className="size-3.5" aria-hidden /> {label}
    </button>
  );
}
