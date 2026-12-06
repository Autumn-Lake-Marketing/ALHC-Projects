// Big move 1: the slack area's types (Nov 2 notes, batch 14, 105: Slack connected once per workspace). The
// settings shape itself is SlackSettings in packages/core/src/slack.ts; these are what the adapter hands the layer
// after asking Slack (src/lib/slack-api.ts, server-only, stays in the adapter).

// A channel the connected Slack app can see (conversations.list).
export type SlackChannelInput = { id: string; name: string; is_private: boolean };

// Who the bot token belongs to (auth.test).
// Dec 3 batch 47: plus the token's scopes (auth.test's x-oauth-scopes header; null when Slack didn't say).
export type SlackIdentity = {
  teamId: string | null;
  teamName: string | null;
  botUserId: string | null;
  scopes?: string[] | null;
};

// Dec 3 batch 47 (note 15): a person found in Slack by email (users.lookupByEmail), to send a link code to.
export type SlackMemberInput = { slackUserId: string; slackTeamId: string; displayName: string | null; email: string | null };
