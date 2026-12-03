import type { Metadata } from "next";
import { AdminPage } from "@/components/admin/admin-chrome";
import { SlackWorkspaceSettings } from "@/components/admin/slack-workspace-settings";
import { requireWorkspaceAdmin } from "@/lib/admin-guard";
import { loadSlackSettings } from "@/lib/actions/slack";
import { requestOrigin } from "@/lib/origin";
import { isSlackSigningConfigured } from "@/lib/slack-verify";

export const metadata: Metadata = { title: "Integrations · Admin console" };

// Admin console → Integrations (Nov 2 notes, batch 14, 105): Slack is connected once for the workspace;
// each project then picks a channel in Settings → Integrations, and each Send Slack message automation can
// pick its own — nobody reconnects per project. Dec 3 batch 47: the page also hands the Slack setup
// checklist the app's address (the request URLs to paste into Slack, and the manifest) and whether the
// signing secret is set (a yes / no; the secret itself never leaves the server).
export default async function AdminIntegrationsPage() {
  await requireWorkspaceAdmin();
  const [settings, origin] = await Promise.all([loadSlackSettings(), requestOrigin()]);
  return (
    <AdminPage title="Integrations" description="Connect Slack once; every project picks its channel.">
      <SlackWorkspaceSettings initial={settings} origin={origin} signingSecretSet={isSlackSigningConfigured()} />
    </AdminPage>
  );
}
