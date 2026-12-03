import type { Metadata } from "next";
import { getViewer } from "@/lib/auth";
import { renderContext } from "@/lib/server/context";
import { getNotificationMuteLink } from "@alhc/core/api/notifications/queries";
import { isMuteScope } from "@alhc/core/notification-mutes";
import { MuteConfirm, MuteLinkProblem } from "./mute-confirm";

export const metadata: Metadata = { title: "Turn off notifications", robots: { index: false } };

// Dec 3 batch 47 (note 12): where an email's "Mute this task / project" link lands (signed in: the proxy sends
// a signed-out visitor to /login with this page as `next`). Opening it changes nothing — mail scanners open
// every link — only its button does. The link works for 7 days and only for the person it was sent to.
export default async function MuteNotificationsPage({ searchParams }: PageProps<"/notifications/mute">) {
  const params = await searchParams;
  const token = typeof params.t === "string" ? params.t : "";
  const requested = typeof params.s === "string" && isMuteScope(params.s) ? params.s : null;
  const [info, viewer] = await Promise.all([getNotificationMuteLink(await renderContext(), token), getViewer()]);
  if (info.status !== "ok") return <MuteLinkProblem status={info.status} email={viewer.user?.email ?? null} />;
  if (!info.task && !info.project) return <MuteLinkProblem status="no_access" email={null} />;
  const scope = requested === "project" && info.project ? "project" : info.task ? "task" : "project";
  return <MuteConfirm token={token} initialScope={scope} task={info.task} project={info.project} muted={info.muted} />;
}
