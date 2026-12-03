-- Dec 3 batch 47 (Avi's notes 15 and 16, second wave): Slack DMs and replies from Slack.
-- Additive only: new columns on comments, two new tables, new functions, and asserted patches of
-- notification_wanted, apply_notification_settings, on_comment_slack, and queue_project_slack_activity.
-- No object or row is removed and there is no tail.
--
--   1. DMs (note 15): a person who linked their Slack account gets their notifications as Slack DMs, by kind
--      (notification_preferences channel 'slack'; on by default for assignments, @mentions, approval requests,
--      comments, and reminders) and never for a muted task or project. queue_notification_slack(item) runs from
--      the Inbox pipeline (apply_notification_settings) and writes one slack_dm_outbox row (no token on it, no
--      client access). The app's drain claims rows (claim_slack_dms, service role), which checks again at send
--      time (still linked, still wanted, not muted, can still open the task), posts chat.postMessage to the
--      linked Slack member id, and reports back (complete_slack_dm: a gone account breaks the link, a missing
--      scope is recorded for the admin checklist, a revoked token marks the connection broken).
--   2. Inbound (note 16): the verified Slack routes call two service-role functions. create_task_from_slack makes
--      a task in the project whose channel the message is in, as the linked person (Editor+ there), once per
--      message and person. record_slack_thread_reply turns a reply in a task's thread (one the app posted) into a
--      comment on that task as the linked person (Commenter+), once per Slack event and message. A comment that
--      came from Slack is never posted back to the channel it came from (comments.slack_channel_id).

create or replace function public.alhc_patch_function(target regprocedure, variadic edits text[])
returns void
language plpgsql
set search_path = ''
as $$
declare
  def text := pg_get_functiondef(target);
  hits integer;
begin
  if coalesce(array_length(edits, 1), 0) = 0 or array_length(edits, 1) % 2 <> 0 then
    raise exception 'alhc_patch_function(%): pass (old, new) text pairs', target;
  end if;
  for i in 1 .. array_length(edits, 1) / 2 loop
    if coalesce(edits[2 * i - 1], '') = '' then
      raise exception 'alhc_patch_function(%): edit % has no text to replace', target, i;
    end if;
    hits := (length(def) - length(replace(def, edits[2 * i - 1], ''))) / length(edits[2 * i - 1]);
    if hits <> 1 then
      raise exception 'alhc_patch_function(%): edit % matched % times (expected exactly once)', target, i, hits;
    end if;
    def := replace(def, edits[2 * i - 1], edits[2 * i]);
  end loop;
  execute def;
end;
$$;

revoke all on function public.alhc_patch_function(regprocedure, text[]) from public, anon, authenticated;

-- 1. comments: where a comment came from in Slack ----------------------------------------------------------

alter table public.comments
  add column if not exists slack_channel_id text,
  add column if not exists slack_message_ts text;

alter table public.comments
  add constraint comments_slack_channel_id_check check (slack_channel_id is null or slack_channel_id ~ '^[A-Z0-9]{6,30}$'),
  add constraint comments_slack_message_ts_check check (slack_message_ts is null or slack_message_ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$');

create unique index if not exists comments_slack_message_idx
  on public.comments (slack_channel_id, slack_message_ts) where slack_message_ts is not null;

-- Only the database writes them (record_slack_thread_reply runs as the owner, not as a client role).
create or replace function public.guard_comment_slack()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if public.is_client_role() then
    if tg_op = 'INSERT' and (new.slack_channel_id is not null or new.slack_message_ts is not null) then
      raise exception 'Slack columns are set by the app' using errcode = 'insufficient_privilege';
    end if;
    if tg_op = 'UPDATE' and (new.slack_channel_id is distinct from old.slack_channel_id
        or new.slack_message_ts is distinct from old.slack_message_ts) then
      raise exception 'Slack columns are set by the app' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end;
$$;

create trigger comments_04e_guard_slack
  before insert or update on public.comments
  for each row execute function public.guard_comment_slack();

-- 2. slack_dm_outbox: one row per Slack DM (no client access, no token) ---------------------------------------

create table if not exists public.slack_dm_outbox (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  profile_id uuid not null references public.profiles (id),
  inbox_item_id uuid,
  category text not null check (char_length(category) between 1 and 40),
  task_id uuid,
  project_id uuid,
  -- What the DM is about besides a task, kept on the row: the Inbox row may never be stored (the person turned
  -- that kind's Inbox switch off), and the send-time check must still see the message / status update.
  message_id uuid,
  team_message_id uuid,
  status_update_id uuid,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'mocked', 'failed', 'cancelled')),
  attempts integer not null default 0 check (attempts between 0 and 20),
  max_attempts integer not null default 5 check (max_attempts between 1 and 10),
  send_after timestamptz not null default now(),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  failure_kind text check (failure_kind is null or failure_kind in ('gone', 'scope', 'auth', 'retry', 'error', 'blocked')),
  slack_ts text check (slack_ts is null or slack_ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$'),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists slack_dm_outbox_workspace_idx on public.slack_dm_outbox (workspace_id);
create index if not exists slack_dm_outbox_profile_idx on public.slack_dm_outbox (profile_id);
create index if not exists slack_dm_outbox_due_idx on public.slack_dm_outbox (send_after) where status in ('pending', 'sending');

create trigger slack_dm_outbox_set_updated_at
  before update on public.slack_dm_outbox
  for each row execute function public.set_updated_at();

alter table public.slack_dm_outbox enable row level security;
revoke all on public.slack_dm_outbox from anon, authenticated;
select public.alhc_revoke_anon_grants(array['slack_dm_outbox']);
select public.alhc_revoke_client_truncate(array['slack_dm_outbox']);

-- 3. slack_inbound_events: Slack events and shortcuts already handled (retries are answered the same) ---------

create table if not exists public.slack_inbound_events (
  event_key text primary key check (char_length(event_key) between 3 and 300),
  kind text not null check (kind in ('reply', 'shortcut')),
  result jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.slack_inbound_events enable row level security;
revoke all on public.slack_inbound_events from anon, authenticated;
select public.alhc_revoke_anon_grants(array['slack_inbound_events']);
select public.alhc_revoke_client_truncate(array['slack_inbound_events']);

-- 4. The Slack switch: on by default for what a person acts on --------------------------------------------

select public.alhc_patch_function(
  'public.notification_wanted(uuid, text, text)'::regprocedure,
  '    when channel = ''slack'' then false',
  '    when channel = ''slack'' then category in (''assigned'', ''mention'', ''approval_request'', ''comment'', ''reminder'')'
);

-- 5. Queueing a DM from the Inbox pipeline -------------------------------------------------------------------

create or replace function public.queue_notification_slack(item public.inbox_items)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  category text := public.notification_category(item.kind, item.data);
  ws uuid := public.default_workspace_id();
  target_project uuid;
  parts jsonb;
begin
  if item.recipient_id is null or public.import_context_id() is not null or public.copy_context_id() is not null then
    return;
  end if;
  if item.task_id is null and item.message_id is null and item.team_message_id is null and item.status_update_id is null then
    return;
  end if;
  -- Only people with a live, working link in the connected Slack workspace.
  if not exists (
    select 1 from public.slack_user_links l
    join public.slack_connections c on c.workspace_id = l.workspace_id and c.deleted_at is null
      and c.broken_at is null and c.team_id = l.slack_team_id
    where l.workspace_id = ws and l.profile_id = item.recipient_id
      and l.unlinked_at is null and l.broken_at is null
  ) then
    return;
  end if;
  -- The project the DM is about, as inbox_item_muted reads it: the task's (for this person), else the
  -- item's own, a project message's, or a status update's. Kept on the row so the send-time check applies
  -- project mutes (and the Mute this project link works) for messages and status updates too.
  if item.task_id is not null then
    target_project := public.comment_email_project(item.recipient_id, item.task_id);
  else
    target_project := coalesce(
      item.project_id,
      (select m.project_id from public.project_messages m where m.id = item.message_id),
      (select u.project_id from public.project_status_updates u where u.id = item.status_update_id)
    );
  end if;
  if not public.notification_should_send(item.recipient_id, category, item.task_id, target_project, 'slack') then
    return;
  end if;
  parts := public.inbox_item_email_parts(item, item.recipient_id);
  insert into public.slack_dm_outbox (workspace_id, profile_id, inbox_item_id, category, task_id, project_id,
    message_id, team_message_id, status_update_id, payload)
  values (
    ws, item.recipient_id, item.id, category, item.task_id, target_project,
    item.message_id, item.team_message_id, item.status_update_id,
    parts || jsonb_strip_nulls(jsonb_build_object(
      'category', category,
      'item_kind', item.kind,
      'event', item.data ->> 'event',
      'reminder', (item.data ? 'reminder' or item.data ? 'task_reminder')
    ))
  );
exception when others then
  -- A Slack DM never blocks the notification itself.
  raise warning 'Slack DM skipped (%)', sqlstate;
end;
$$;

select public.alhc_patch_function(
  'public.apply_notification_settings()'::regprocedure,
  '  perform public.queue_notification_email(new);',
  '  perform public.queue_notification_email(new);
  -- Dec 3 batch 47 (note 15): the same notification as a Slack DM for people who linked their Slack.
  perform public.queue_notification_slack(new);'
);

-- 6. Sending: claim (with a check at send time) and the outcome ------------------------------------------------

create or replace function public.slack_dm_block_reason(row_in public.slack_dm_outbox)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  t public.tasks;
  item public.inbox_items;
  target_message uuid;
  target_team_message uuid;
  target_status_update uuid;
begin
  if row_in.created_at < now() - interval '1 day' then
    return 'Not sent: more than a day late';
  end if;
  if not public.profile_is_allowlisted(row_in.profile_id) then
    return 'Not sent: they no longer have access to ALHC Projects';
  end if;
  if not exists (
    select 1 from public.slack_user_links l
    join public.slack_connections c on c.workspace_id = l.workspace_id and c.deleted_at is null
      and c.team_id = l.slack_team_id
    where l.workspace_id = row_in.workspace_id and l.profile_id = row_in.profile_id
      and l.unlinked_at is null and l.broken_at is null
  ) then
    return 'Not sent: their Slack account is no longer linked';
  end if;
  if exists (select 1 from public.slack_connections c where c.workspace_id = row_in.workspace_id
      and c.deleted_at is null and c.broken_at is not null) then
    return 'Not sent: Slack needs to be connected again';
  end if;
  if not public.notification_should_send(row_in.profile_id, row_in.category, row_in.task_id, row_in.project_id, 'slack') then
    return 'Not sent: turned off or muted';
  end if;
  if row_in.task_id is not null then
    select * into t from public.tasks x where x.id = row_in.task_id;
    if t.id is null or t.deleted_at is not null or public.profile_task_role(row_in.profile_id, t.id) is null then
      return 'Not sent: they can no longer open the task';
    end if;
  end if;
  -- The same checks the email path makes (notification_email_block_reason): still an approver, and the
  -- message / status update still there and openable. The targets come from the row itself (the Inbox row may
  -- never have been stored when that kind's Inbox switch is off), else from the Inbox item for older rows.
  if row_in.payload ->> 'event' = 'approver_added' and not exists (
    select 1 from public.task_approvers a
    where a.task_id = row_in.task_id and a.profile_id = row_in.profile_id and a.deleted_at is null
  ) then
    return 'Not sent: no longer an approver of this task';
  end if;
  select * into item from public.inbox_items i where i.id = row_in.inbox_item_id;
  target_message := coalesce(row_in.message_id, item.message_id);
  target_team_message := coalesce(row_in.team_message_id, item.team_message_id);
  target_status_update := coalesce(row_in.status_update_id, item.status_update_id);
  if target_message is not null and not exists (
    select 1 from public.project_messages m
    join public.project_messages th on th.id = coalesce(m.thread_id, m.id) and th.deleted_at is null
    join public.projects pr on pr.id = m.project_id and pr.deleted_at is null
    where m.id = target_message and m.deleted_at is null
      and public.profile_project_role(row_in.profile_id, m.project_id) is not null
  ) then
    return 'Not sent: the message was removed or can no longer be opened';
  end if;
  -- A team's messages are for whoever can view the team (can_view_team / can_read_team), read as this person:
  -- an active member, or a workspace admin of the team's workspace, while the team is live.
  if target_team_message is not null and not exists (
    select 1 from public.team_messages m
    join public.team_messages th on th.id = coalesce(m.thread_id, m.id) and th.deleted_at is null
    join public.teams te on te.id = m.team_id and te.deleted_at is null
    where m.id = target_team_message and m.deleted_at is null
      and (
        exists (select 1 from public.team_members tm
                where tm.team_id = te.id and tm.profile_id = row_in.profile_id and tm.deleted_at is null)
        or public.profile_is_workspace_admin(row_in.profile_id, te.workspace_id)
      )
  ) then
    return 'Not sent: the message was removed or can no longer be opened';
  end if;
  if target_status_update is not null and not exists (
    select 1 from public.project_status_updates u
    join public.projects pr on pr.id = u.project_id and pr.deleted_at is null
    where u.id = target_status_update
      and public.profile_project_role(row_in.profile_id, u.project_id) is not null
  ) then
    return 'Not sent: they can no longer open this project';
  end if;
  if row_in.inbox_item_id is not null and exists (
    select 1 from public.inbox_items i where i.id = row_in.inbox_item_id and i.read_at is not null
  ) then
    return 'Not sent: already read in the Inbox';
  end if;
  return null;
end;
$$;

create or replace function public.claim_slack_dms(max_items integer default 25)
returns setof jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.slack_dm_outbox;
  reason text;
  slack_user text;
begin
  for r in
    select * from public.slack_dm_outbox o
    where (o.status = 'pending' and o.send_after <= now())
       or (o.status = 'sending' and o.updated_at < now() - interval '10 minutes')
    order by o.created_at
    limit greatest(1, least(coalesce(max_items, 25), 100))
    for update skip locked
  loop
    reason := public.slack_dm_block_reason(r);
    if reason is not null then
      update public.slack_dm_outbox o set status = 'failed', failure_kind = 'blocked', last_error = reason
      where o.id = r.id;
      continue;
    end if;
    if r.attempts >= r.max_attempts then
      update public.slack_dm_outbox o set status = 'failed', failure_kind = 'retry',
        last_error = coalesce(o.last_error, 'Gave up after ' || o.attempts || ' tries')
      where o.id = r.id;
      continue;
    end if;
    select l.slack_user_id into slack_user from public.slack_user_links l
    where l.workspace_id = r.workspace_id and l.profile_id = r.profile_id and l.unlinked_at is null and l.broken_at is null
    order by l.linked_at desc limit 1;
    update public.slack_dm_outbox o set status = 'sending', attempts = o.attempts + 1 where o.id = r.id;
    return next jsonb_build_object(
      'id', r.id, 'profile_id', r.profile_id, 'slack_user_id', slack_user, 'category', r.category,
      'task_id', r.task_id, 'project_id', r.project_id, 'payload', r.payload, 'attempts', r.attempts + 1
    );
  end loop;
end;
$$;

create or replace function public.complete_slack_dm(
  target uuid, outcome text, error_code text default null, needed_scopes text[] default null, message_ts text default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.slack_dm_outbox;
  code text := left(regexp_replace(coalesce(error_code, ''), '[^a-z0-9_.:-]', '', 'gi'), 80);
begin
  select * into r from public.slack_dm_outbox o where o.id = target for update;
  if r.id is null or r.status <> 'sending' then
    return 'ignored';
  end if;
  if outcome in ('sent', 'mocked') then
    update public.slack_dm_outbox o set status = outcome, sent_at = now(), last_error = null, failure_kind = null,
      slack_ts = case when coalesce(message_ts, '') ~ '^[0-9]{1,20}\.[0-9]{1,20}$' then message_ts end
    where o.id = r.id;
    return outcome;
  end if;
  if outcome = 'retry' and r.attempts < r.max_attempts then
    update public.slack_dm_outbox o set status = 'pending', failure_kind = 'retry',
      last_error = 'Slack answered ' || coalesce(nullif(code, ''), 'an error') || ' (will try again)',
      send_after = now() + public.integration_retry_delay(r.attempts)
    where o.id = r.id;
    return 'pending';
  end if;
  update public.slack_dm_outbox o set status = 'failed',
    failure_kind = case when outcome in ('gone', 'scope', 'auth', 'retry') then outcome else 'error' end,
    last_error = 'Slack answered ' || coalesce(nullif(code, ''), 'an error')
  where o.id = r.id;
  if outcome = 'gone' then
    -- The Slack account was deactivated or can't be messaged: the person sees "Reconnect" in Settings.
    update public.slack_user_links l set broken_at = now(), broken_reason = left(coalesce(nullif(code, ''), 'user_not_found'), 200)
    where l.workspace_id = r.workspace_id and l.profile_id = r.profile_id and l.unlinked_at is null and l.broken_at is null;
  elsif outcome = 'scope' then
    -- The admin checklist lists what to add (Admin console → Integrations → Slack setup).
    update public.slack_connections c set missing_scopes = (
        select array_agg(distinct s order by s) from unnest(coalesce(c.missing_scopes, '{}'::text[]) || coalesce((
          select array_agg(x) from unnest(needed_scopes) x where x ~ '^[a-z:._]{3,60}$'
        ), '{}'::text[])) s
      )
    where c.workspace_id = r.workspace_id and c.deleted_at is null;
  elsif outcome = 'auth' then
    update public.slack_connections c set broken_at = now(), broken_reason = left(coalesce(nullif(code, ''), 'invalid_auth'), 200)
    where c.workspace_id = r.workspace_id and c.deleted_at is null and c.broken_at is null;
  end if;
  return 'failed';
end;
$$;

-- 7. A comment that came from Slack isn't posted back to the channel it came from ---------------------------

select public.alhc_patch_function(
  'public.on_comment_slack()'::regprocedure,
  '      ''body'', new.body,',
  '      ''body'', new.body,
      ''skip_channel'', new.slack_channel_id,'
);

select public.alhc_patch_function(
  'public.queue_project_slack_activity(uuid, text, uuid, jsonb)'::regprocedure,
  '    continue when token is null;',
  '    continue when token is null;
    -- Dec 3 batch 47: a reply typed in Slack is already in that channel.
    continue when data ->> ''skip_channel'' is not null and target.slack_channel_id = data ->> ''skip_channel'';'
);

-- 8. Inbound: who is writing, from which Slack workspace ----------------------------------------------------

-- The live connection for a Slack team and the linked person for a Slack member (internal).
create or replace function public.slack_inbound_person(team text, slack_user text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.slack_connections;
  person uuid;
begin
  select * into conn from public.slack_connections c
  where c.deleted_at is null and c.team_id = team
  order by c.connected_at desc limit 1;
  if conn.workspace_id is null then
    return jsonb_build_object('status', 'not_connected');
  end if;
  update public.slack_connections c set last_event_at = now() where c.workspace_id = conn.workspace_id;
  if slack_user is not null and slack_user = conn.bot_user_id then
    return jsonb_build_object('status', 'bot', 'workspace_id', conn.workspace_id);
  end if;
  select l.profile_id into person from public.slack_user_links l
  where l.workspace_id = conn.workspace_id and l.slack_team_id = team and l.slack_user_id = slack_user
    and l.unlinked_at is null and l.broken_at is null
  order by l.linked_at desc limit 1;
  if person is null or not public.profile_is_allowlisted(person) then
    return jsonb_build_object('status', 'not_linked', 'workspace_id', conn.workspace_id);
  end if;
  return jsonb_build_object('status', 'ok', 'workspace_id', conn.workspace_id, 'profile_id', person);
end;
$$;

-- Slack's <@U123> mentions become @Name for linked people, else @Slack user (internal).
create or replace function public.slack_text_mentions(workspace uuid, body text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  out_text text := coalesce(body, '');
  m text[];
  handle text;
begin
  for m in select regexp_matches(out_text, '<@([UW][A-Z0-9]{2,30})(\|[^>]*)?>', 'g') loop
    handle := null;
    select public.profile_handle(l.profile_id) into handle from public.slack_user_links l
    where l.workspace_id = workspace and l.slack_user_id = m[1] and l.unlinked_at is null limit 1;
    out_text := replace(out_text, '<@' || m[1] || coalesce(m[2], '') || '>', coalesce(handle, '@Slack user'));
  end loop;
  return out_text;
end;
$$;

-- 9. Inbound: "Create task in ALHC" (message shortcut) -------------------------------------------------------

create or replace function public.create_task_from_slack(
  team text, slack_user text, channel text, message_ts text, task_title text, task_notes text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  key_text text;
  seen jsonb;
  who jsonb;
  person uuid;
  project uuid;
  first_section uuid;
  new_task uuid;
  previous_sub text;
  clean_title text := left(btrim(regexp_replace(coalesce(task_title, ''), '\s+', ' ', 'g')), 500);
  result jsonb;
begin
  if coalesce(team, '') !~ '^T[A-Z0-9]{2,30}$' or coalesce(slack_user, '') !~ '^[UW][A-Z0-9]{2,30}$'
     or coalesce(channel, '') !~ '^[A-Z0-9]{6,30}$' or coalesce(message_ts, '') !~ '^[0-9]{1,20}\.[0-9]{1,20}$' then
    return jsonb_build_object('status', 'invalid');
  end if;
  -- One task per message and person: running the shortcut again (or a retry) answers the same task.
  key_text := 'shortcut:' || team || ':' || channel || ':' || message_ts || ':' || slack_user;
  perform pg_advisory_xact_lock(hashtext(key_text));
  select e.result into seen from public.slack_inbound_events e where e.event_key = key_text;
  if seen is not null and exists (
    select 1 from public.tasks x where x.id = (seen ->> 'task_id')::uuid and x.deleted_at is null
  ) then
    return seen || jsonb_build_object('status', 'duplicate');
  end if;

  who := public.slack_inbound_person(team, slack_user);
  if who ->> 'status' <> 'ok' then
    return jsonb_build_object('status', who ->> 'status');
  end if;
  person := (who ->> 'profile_id')::uuid;

  -- The project whose channel this is, where the person can add tasks.
  select c.project_id into project
  from public.project_slack_channels c
  join public.slack_destinations d on d.id = c.destination_id and d.deleted_at is null and d.kind = 'channel'
  join public.projects p on p.id = c.project_id and p.deleted_at is null and p.archived_at is null
  where c.deleted_at is null and d.slack_channel_id = channel and p.workspace_id = (who ->> 'workspace_id')::uuid
  order by coalesce(public.project_role_rank(public.profile_project_role(person, c.project_id)), 0) desc, c.created_at
  limit 1;
  if project is null then
    return jsonb_build_object('status', 'no_channel');
  end if;
  if coalesce(public.project_role_rank(public.profile_project_role(person, project)), 0) < public.project_role_rank('editor') then
    return jsonb_build_object('status', 'no_access', 'project_id', project);
  end if;
  if clean_title = '' then
    clean_title := 'Task from Slack';
  end if;

  previous_sub := current_setting('request.jwt.claim.sub', true);
  perform set_config('request.jwt.claim.sub', person::text, true);
  select s.id into first_section from public.sections s
  where s.project_id = project and s.deleted_at is null
  order by s.sort_order, s.created_at limit 1;
  insert into public.tasks (home_project_id, title, notes, source, created_by)
  values (project, clean_title, left(nullif(btrim(coalesce(task_notes, '')), ''), 20000), 'manual', person)
  returning id into new_task;
  if first_section is not null then
    update public.task_projects set section_id = first_section
    where task_id = new_task and project_id = project and deleted_at is null;
  end if;
  update public.task_stories set data = data || '{"via": "slack"}'::jsonb
  where task_id = new_task and kind = 'created';
  perform set_config('request.jwt.claim.sub', coalesce(previous_sub, ''), true);

  result := jsonb_build_object('task_id', new_task, 'project_id', project);
  insert into public.slack_inbound_events (event_key, kind, result) values (key_text, 'shortcut', result)
  on conflict (event_key) do update set result = excluded.result;
  return result || jsonb_build_object('status', 'created');
end;
$$;

-- 10. Inbound: a reply in a task's Slack thread becomes a comment --------------------------------------------

create or replace function public.record_slack_thread_reply(
  event_id text, team text, channel text, thread text, message_ts text, slack_user text, body text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  key_text text;
  seen jsonb;
  who jsonb;
  person uuid;
  th public.slack_task_threads;
  t public.tasks;
  clean_body text;
  previous_sub text;
  new_comment uuid;
  result jsonb;
begin
  if coalesce(event_id, '') !~ '^[A-Za-z0-9]{4,64}$' or coalesce(team, '') !~ '^T[A-Z0-9]{2,30}$'
     or coalesce(channel, '') !~ '^[A-Z0-9]{6,30}$'
     or coalesce(thread, '') !~ '^[0-9]{1,20}\.[0-9]{1,20}$' or coalesce(message_ts, '') !~ '^[0-9]{1,20}\.[0-9]{1,20}$'
     or coalesce(slack_user, '') !~ '^[UW][A-Z0-9]{2,30}$' then
    return jsonb_build_object('status', 'invalid');
  end if;
  key_text := 'event:' || team || ':' || event_id;
  perform pg_advisory_xact_lock(hashtext(key_text));
  select e.result into seen from public.slack_inbound_events e where e.event_key = key_text;
  if seen is not null then
    return seen || jsonb_build_object('status', 'duplicate');
  end if;
  -- The same message under another event id.
  select jsonb_build_object('comment_id', c.id, 'task_id', c.task_id) into seen from public.comments c
  where c.slack_channel_id = channel and c.slack_message_ts = message_ts;
  if seen is not null then
    return seen || jsonb_build_object('status', 'duplicate');
  end if;

  select * into th from public.slack_task_threads x
  where x.slack_channel_id = channel and x.thread_ts = thread and x.deleted_at is null;
  if th.thread_key is null or message_ts = thread then
    return jsonb_build_object('status', 'not_thread');
  end if;

  who := public.slack_inbound_person(team, slack_user);
  if who ->> 'status' <> 'ok' then
    return jsonb_build_object('status', who ->> 'status', 'task_id', th.task_id);
  end if;
  person := (who ->> 'profile_id')::uuid;

  -- The thread's top-level task (subtasks post in it).
  select * into t from public.tasks x where x.id = coalesce(
    (select y.root_task_id from public.tasks y where y.id = th.task_id), th.task_id);
  if t.id is null or t.deleted_at is not null then
    return jsonb_build_object('status', 'task_unavailable');
  end if;
  if coalesce(public.project_role_rank(public.profile_task_role(person, t.id)), 0) < public.project_role_rank('commenter') then
    return jsonb_build_object('status', 'no_access', 'task_id', t.id);
  end if;

  clean_body := btrim(public.slack_text_mentions((who ->> 'workspace_id')::uuid, body));
  clean_body := replace(replace(replace(clean_body, '&lt;', '<'), '&gt;', '>'), '&amp;', '&');
  clean_body := left(clean_body, 10000);
  if clean_body = '' then
    return jsonb_build_object('status', 'empty');
  end if;

  previous_sub := current_setting('request.jwt.claim.sub', true);
  perform set_config('request.jwt.claim.sub', person::text, true);
  insert into public.comments (task_id, author_id, body, slack_channel_id, slack_message_ts)
  values (t.id, person, clean_body, channel, message_ts)
  returning id into new_comment;
  perform set_config('request.jwt.claim.sub', coalesce(previous_sub, ''), true);

  result := jsonb_build_object('comment_id', new_comment, 'task_id', t.id);
  insert into public.slack_inbound_events (event_key, kind, result) values (key_text, 'reply', result);
  return result || jsonb_build_object('status', 'posted');
end;
$$;

-- 11. Who may run what ---------------------------------------------------------------------------------------

select public.alhc_revoke_anon_execute(array[
  'guard_comment_slack()',
  'queue_notification_slack(public.inbox_items)',
  'slack_dm_block_reason(public.slack_dm_outbox)',
  'claim_slack_dms(integer)',
  'complete_slack_dm(uuid, text, text, text[], text)',
  'slack_inbound_person(text, text)',
  'slack_text_mentions(uuid, text)',
  'create_task_from_slack(text, text, text, text, text, text)',
  'record_slack_thread_reply(text, text, text, text, text, text, text)'
]);
revoke all on function public.queue_notification_slack(public.inbox_items) from public, anon, authenticated;
revoke all on function public.slack_dm_block_reason(public.slack_dm_outbox) from public, anon, authenticated;
revoke all on function public.slack_inbound_person(text, text) from public, anon, authenticated;
revoke all on function public.slack_text_mentions(uuid, text) from public, anon, authenticated;
revoke all on function public.claim_slack_dms(integer) from public, anon, authenticated;
revoke all on function public.complete_slack_dm(uuid, text, text, text[], text) from public, anon, authenticated;
revoke all on function public.create_task_from_slack(text, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.record_slack_thread_reply(text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.guard_comment_slack() to authenticated;
grant execute on function public.claim_slack_dms(integer) to service_role;
grant execute on function public.complete_slack_dm(uuid, text, text, text[], text) to service_role;
grant execute on function public.create_task_from_slack(text, text, text, text, text, text) to service_role;
grant execute on function public.record_slack_thread_reply(text, text, text, text, text, text, text) to service_role;
grant all on public.slack_dm_outbox to service_role;
grant all on public.slack_inbound_events to service_role;

-- Batch 47 (merge follow-up): the every-minute delivery kick also wakes the app for a due Slack DM, so DMs
-- go out within a minute like emails (not only after the next action or the daily cron).
select public.alhc_patch_function(
  'public.alhc_kick_delivery()'::regprocedure,
  $old$  if not exists (
       select 1 from public.email_outbox o$old$,
  $new$  if not exists (
       select 1 from public.slack_dm_outbox d
       where d.send_after <= now() and d.attempts < d.max_attempts
         and (d.status = 'pending' or (d.status = 'sending' and d.updated_at < now() - interval '10 minutes'))
     )
     and not exists (
       select 1 from public.email_outbox o$new$
);
