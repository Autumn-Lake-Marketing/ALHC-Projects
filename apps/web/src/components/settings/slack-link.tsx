"use client";

import { useCallback, useEffect, useRef, useState, useTransition, type KeyboardEvent } from "react";
import { AlertTriangle, MessageSquare } from "lucide-react";
import { useConfirm } from "@/components/confirm";
import { useNotify } from "@/components/toast";
import { Skeleton } from "@/components/ui";
import { confirmSlackLink, loadSlackSettings, startSlackLink, unlinkSlack } from "@/lib/actions/slack";
import {
  SLACK_RESEND_SECONDS,
  cleanSlackLinkCode,
  slackEmailProblem,
  slackLinkBrokenMessage,
  slackLinkCodeProblem,
  slackLinkStatusMessage,
  type SlackLink,
  type SlackSettings,
} from "@alhc/core/slack";

// Dec 3 batch 47 (note 15): Settings → Notifications → "Slack". Once a workspace admin connected the
// workspace's Slack app, anyone connects their own Slack account here: the app looks them up in Slack by
// their sign-in email (or one they type), DMs them a 6-number code, and they type it back. Linked shows who
// they are in Slack with Unlink; a link Slack can no longer reach says why with Reconnect.
//
// The card loads its own state when it opens, so the Settings modal's data stays as it was.
type Step =
  | { kind: "idle" }
  | { kind: "email"; tried: string | null }
  | { kind: "code"; sentTo: string | null; sentAt: number; email: string | null };

// A live, working link in the connected Slack workspace (DMs go out only then).
export function slackLinkWorks(settings: SlackSettings | null): boolean {
  return Boolean(settings?.connected && settings.me && !settings.me.broken);
}

export function SlackLinkSection({
  initial,
  onLinkedChange,
}: {
  initial?: SlackSettings | null;
  // Dec 3 batch 47 (S10): tells Settings → Notifications whether to show the Slack column (a working link).
  onLinkedChange?: (linked: boolean) => void;
}) {
  const [settings, setSettings] = useState<SlackSettings | null>(initial ?? null);
  const [failed, setFailed] = useState(false);
  const linked = slackLinkWorks(settings);

  useEffect(() => {
    onLinkedChange?.(linked);
  }, [linked, onLinkedChange]);

  const load = useCallback(() => {
    loadSlackSettings()
      .then(setSettings)
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    if (initial === undefined) load();
  }, [initial, load]);

  if (failed) {
    return (
      <p role="alert" className="text-xs text-zinc-500">
        Couldn’t load your Slack settings.{" "}
        <button
          type="button"
          onClick={() => {
            setFailed(false);
            load();
          }}
          className="font-medium text-accent-700 hover:underline"
        >
          Try again
        </button>
      </p>
    );
  }
  if (!settings) {
    return (
      <div role="status" className="rounded-lg border border-zinc-200 p-4">
        <span className="sr-only">Loading your Slack settings…</span>
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="mt-2 h-4 w-2/3" />
      </div>
    );
  }
  // Nothing to link to until a workspace admin connects Slack.
  if (!settings.connected) return null;
  return (
    <SlackLinkCard
      teamName={settings.teamName}
      link={settings.me}
      onLinkChange={(me) => setSettings((s) => (s ? { ...s, me } : s))}
    />
  );
}

export function SlackLinkCard({
  teamName,
  link,
  onLinkChange,
}: {
  teamName: string | null;
  link: SlackLink | null;
  onLinkChange: (link: SlackLink | null) => void;
}) {
  const notify = useNotify();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const broken = link ? slackLinkBrokenMessage(link.broken) : null;

  const send = (email: string | null) => {
    setError(null);
    start(async () => {
      const result = await startSlackLink(email);
      if (result.error) {
        setError(result.error);
        return;
      }
      if (result.needsEmail) {
        setStep({ kind: "email", tried: result.triedEmail ?? null });
        return;
      }
      setStep({ kind: "code", sentTo: result.sentTo ?? null, sentAt: Date.now(), email });
    });
  };

  const cancel = () => {
    setError(null);
    setStep({ kind: "idle" });
  };

  const unlink = async () => {
    const ok = await confirm({
      title: "Unlink your Slack?",
      message: "ALHC Projects stops sending you anything in Slack. You can connect it again any time.",
      confirmLabel: "Unlink",
      tone: "danger",
    });
    if (!ok) return;
    start(async () => {
      const result = await unlinkSlack();
      if (result.error) notify(result.error);
      else {
        onLinkChange(null);
        setStep({ kind: "idle" });
        notify("Slack unlinked");
      }
    });
  };

  return (
    <section className="rounded-lg border border-zinc-200 p-4" aria-labelledby="slack-link-heading" data-slack-link={step.kind}>
      <div className="flex items-start gap-3">
        <MessageSquare className="mt-0.5 size-5 shrink-0 text-zinc-700" aria-hidden />
        <div className="min-w-0 flex-1">
          <h3 id="slack-link-heading" className="text-sm font-semibold text-zinc-900">
            Slack
          </h3>
          {link && step.kind === "idle" ? (
            <>
              <p className="mt-1 text-sm text-zinc-700">
                Linked as <span className="font-medium text-zinc-900">{link.displayName ?? "your Slack account"}</span>
                {teamName ? <> in {teamName}</> : null}.
              </p>
              {broken ? (
                <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-800" role="status">
                  <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden />
                  <span>Slack can’t reach you any more. {broken}</span>
                </p>
              ) : null}
              <div className="mt-3 flex flex-wrap gap-2">
                {broken ? (
                  <button type="button" disabled={pending} onClick={() => send(null)} className="btn-primary">
                    {pending ? "Sending a code…" : "Reconnect"}
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={pending}
                  onClick={unlink}
                  data-slack-unlink
                  // Alone on its row, the ghost button's padding would indent its word past the text above.
                  className={`btn-ghost text-red-700 hover:bg-red-50${broken ? "" : " -ml-2"}`}
                >
                  Unlink
                </button>
              </div>
            </>
          ) : step.kind === "idle" ? (
            <>
              <p className="mt-1 text-sm text-zinc-600">
                Connect your Slack account{teamName ? ` in ${teamName}` : ""}. We’ll send you a code in Slack to make sure
                it’s you.
              </p>
              <button type="button" disabled={pending} onClick={() => send(null)} className="btn-primary mt-3">
                {pending ? "Looking you up in Slack…" : "Connect your Slack account"}
              </button>
            </>
          ) : step.kind === "email" ? (
            <EmailStep tried={step.tried} pending={pending} onSend={send} onCancel={cancel} />
          ) : (
            <CodeStep
              key={step.sentAt}
              sentTo={step.sentTo}
              sentAt={step.sentAt}
              pending={pending}
              onResend={() => send(step.email)}
              onCancel={cancel}
              onConfirm={(code, done) =>
                start(async () => {
                  setError(null);
                  const result = await confirmSlackLink(code);
                  if (result.error) {
                    setError(result.error);
                    return done(false);
                  }
                  if (result.status === "linked" && result.link) {
                    onLinkChange(result.link);
                    setStep({ kind: "idle" });
                    notify("Slack connected");
                    return done(true);
                  }
                  const { message, restart } = slackLinkStatusMessage({
                    status: result.status ?? "no_request",
                    triesLeft: result.triesLeft ?? null,
                  });
                  setError(message);
                  if (restart) setStep({ kind: "idle" });
                  done(false);
                })
              }
            />
          )}
          {error ? (
            <p role="alert" className="mt-2 text-xs text-red-700">
              {error}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}

// Escape goes back a step here instead of closing the Settings modal.
function onEscape(event: KeyboardEvent, cancel: () => void) {
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  cancel();
}

function EmailStep({
  tried,
  pending,
  onSend,
  onCancel,
}: {
  tried: string | null;
  pending: boolean;
  onSend: (email: string) => void;
  onCancel: () => void;
}) {
  const [email, setEmail] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      className="mt-1"
      onKeyDown={(e) => onEscape(e, onCancel)}
      onSubmit={(e) => {
        e.preventDefault();
        const p = slackEmailProblem(email);
        setProblem(p);
        if (!p) onSend(email.trim());
      }}
    >
      <p className="text-sm text-zinc-600">
        {tried ? (
          <>
            We couldn’t find <span className="font-medium text-zinc-900">{tried}</span> in Slack.{" "}
          </>
        ) : null}
        Type the email you use in Slack.
      </p>
      <label htmlFor="slack-link-email" className="mt-3 block text-xs font-medium text-zinc-700">
        The email you use in Slack
      </label>
      <div className="mt-1 flex flex-col gap-2 sm:flex-row">
        <input
          id="slack-link-email"
          type="email"
          autoComplete="email"
          autoFocus
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setProblem(null);
          }}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? "slack-link-email-problem" : undefined}
          className="field min-w-0 flex-1"
        />
        <span className="flex gap-2">
          <button type="submit" disabled={pending} className="btn-primary">
            {pending ? "Sending…" : "Send code"}
          </button>
          <button type="button" onClick={onCancel} className="btn-ghost">
            Cancel
          </button>
        </span>
      </div>
      {problem ? (
        <p id="slack-link-email-problem" role="alert" className="mt-1 text-xs text-red-700">
          {problem}
        </p>
      ) : null}
    </form>
  );
}

function CodeStep({
  sentTo,
  sentAt,
  pending,
  onResend,
  onCancel,
  onConfirm,
}: {
  sentTo: string | null;
  sentAt: number;
  pending: boolean;
  onResend: () => void;
  onCancel: () => void;
  onConfirm: (code: string, done: (ok: boolean) => void) => void;
}) {
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const input = useRef<HTMLInputElement>(null);
  const wait = Math.max(0, SLACK_RESEND_SECONDS - Math.floor((now - sentAt) / 1000));

  useEffect(() => {
    input.current?.focus();
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <form
      className="mt-1"
      onKeyDown={(e) => onEscape(e, onCancel)}
      onSubmit={(e) => {
        e.preventDefault();
        const p = slackLinkCodeProblem(code);
        setProblem(p);
        if (p) return;
        onConfirm(code, (ok) => {
          if (!ok) {
            setCode("");
            input.current?.focus();
          }
        });
      }}
    >
      <p className="text-sm text-zinc-600">
        We sent a code to your Slack{sentTo ? <> ({sentTo})</> : null}. Open the message from ALHC Projects and type the
        code here.
      </p>
      <label htmlFor="slack-link-code" className="mt-3 block text-xs font-medium text-zinc-700">
        Code from Slack
      </label>
      <div className="mt-1 flex flex-col gap-2 sm:flex-row">
        <input
          ref={input}
          id="slack-link-code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          placeholder="123456"
          value={code}
          onChange={(e) => {
            setCode(cleanSlackLinkCode(e.target.value));
            setProblem(null);
          }}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? "slack-link-code-problem" : undefined}
          className="field w-full font-mono tracking-widest sm:w-36"
        />
        <span className="flex flex-wrap gap-2">
          <button type="submit" disabled={pending} className="btn-primary">
            {pending ? "Checking…" : "Confirm"}
          </button>
          <button type="button" onClick={onCancel} className="btn-ghost">
            Cancel
          </button>
        </span>
      </div>
      {problem ? (
        <p id="slack-link-code-problem" role="alert" className="mt-1 text-xs text-red-700">
          {problem}
        </p>
      ) : null}
      <p className="mt-2 text-xs text-zinc-500">
        Didn’t get it?{" "}
        {wait > 0 ? (
          <span>You can send a new code in {wait} s.</span>
        ) : (
          <button type="button" disabled={pending} onClick={onResend} className="font-medium text-accent-700 hover:underline">
            Send a new code
          </button>
        )}
      </p>
    </form>
  );
}
