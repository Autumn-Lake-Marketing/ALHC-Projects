// Dec 3 batch 47 (note 16, outbound): a project's own Slack channel. The settings shape itself is
// ProjectSlackChannel in packages/core/src/slack-channels.ts; these are what the adapter hands the layer after
// asking Slack (conversations.create / conversations.info, server-only, in the web app's slack-api.ts).
export type { ProjectSlackChannel, SlackActivityEvent } from "../../slack-channels";

// A channel the app just made or joined.
export type SlackChannelRef = { id: string; name: string; isPrivate: boolean };

// What to connect: a channel the workspace's app already lists (a slack_destinations id). A channel the app
// just made is listed first (registerProjectSlackChannel, from Slack's own answer).
export type ProjectSlackChannelChoice = { destinationId: string };
