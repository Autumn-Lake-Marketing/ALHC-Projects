// Dec 3 batch 47 (note 16, outbound): reads of a project's Slack channel. Every read runs as the caller
// through ctx.db; no Next.js here.
import { read, type ApiContext } from "../core/context";
import { maybe } from "../core/db";
import { id } from "../core/validate";
import { parseProjectSlackChannel, type ProjectSlackChannel } from "../../slack-channels";

// The project's channel for its members (names and ids only); null when none is connected.
export const loadProjectSlackChannel = read(async (ctx: ApiContext, projectId: string): Promise<ProjectSlackChannel | null> => {
  const project = id(projectId, "project");
  const data = maybe(await ctx.db.rpc("project_slack_channel", { target_project: project }), "the project's Slack channel");
  return parseProjectSlackChannel(data);
});

// Whether the caller may connect or change the project's channel (its Owners). The adapter asks before it
// calls Slack with the workspace's token. An error reads as no.
export async function canManageProjectSlack(ctx: ApiContext, projectId: string): Promise<boolean> {
  const project = id(projectId, "project");
  const { data, error } = await ctx.db.rpc("can_manage_project_slack", { target_project: project });
  return !error && data === true;
}
