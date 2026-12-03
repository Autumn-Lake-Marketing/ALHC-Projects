-- Dec 3 batch 47 (Avi's note 16, outbound half): a project's own Slack channel with its activity.
-- Additive only: two new tables, new columns on integration_outbox, new functions, and asserted patches of
-- claim_integration_outbox, complete_integration_outbox, and list_integration_deliveries. No object or row
-- is removed and there is no tail.
--
--   1. A project's Owners connect one Slack channel to the project (project_slack_channels): a channel the
--      app made for it (conversations.create, called by the app) or one the workspace's app already sees.
--      The channel is a slack_destinations row like any other, so automations can pick it too.
--   2. Project activity posts there by default: a task is created, assigned, completed, gets a comment, is
--      sent for approval or decided, or its due date changes. Each kind can be turned off per project.
--   3. One Slack thread per task: the first post about a task is a card (title linked back to the task,
--      project, assignee, due, Open task) and later posts are replies in its thread (slack_task_threads).
--      Subtasks post in their top-level task's thread.
--   4. Posts reuse integration_outbox: the same drain, retries with backoff, and the project's delivery log.
--      Rows of one thread are claimed one at a time in order, and the claim adds the thread's ts once the
--      first post landed; complete_integration_outbox records that ts from the drain's answer.
-- Nothing is posted for imports, copies, private tasks (no project), trashed tasks, or archived projects.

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

-- 1. integration_outbox: which thread a row belongs to, and which project activity it is -------------------

alter table public.integration_outbox
  add column if not exists slack_thread_key text,
  add column if not exists slack_activity text;

alter table public.integration_outbox
  add constraint integration_outbox_slack_activity_check check (
    slack_activity is null or slack_activity in (
      'task_created', 'assigned', 'completed', 'comment', 'approval_sent', 'approval_decided', 'due_changed'
    )
  ),
  add constraint integration_outbox_slack_thread_key_check check (
    slack_thread_key is null or slack_thread_key ~ '^[0-9a-f-]{36}:[A-Z0-9]{6,30}$'
  );

create index if not exists integration_outbox_slack_thread_idx on public.integration_outbox (slack_thread_key, created_at)
  where slack_thread_key is not null and status in ('pending', 'sending');

comment on column public.integration_outbox.slack_thread_key is
  'Dec 3 batch 47: "<top-level task id>:<Slack channel id>" for a project channel''s activity post that belongs '
  'in a task''s thread; rows of one key are claimed one at a time, oldest first.';
comment on column public.integration_outbox.slack_activity is
  'Dec 3 batch 47: which project activity a channel post is about (null for automations'' Slack messages).';

-- 2. project_slack_channels: a project's own channel and what it posts -------------------------------------

create table if not exists public.project_slack_channels (
  project_id uuid primary key references public.projects (id),
  destination_id uuid not null references public.slack_destinations (id),
  events text[] not null default '{task_created,assigned,completed,comment,approval_sent,approval_decided,due_changed}'::text[],
  threaded boolean not null default true,
  created_by uuid references public.profiles (id),
  updated_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint project_slack_channels_events_check check (
    events <@ array['task_created', 'assigned', 'completed', 'comment', 'approval_sent', 'approval_decided', 'due_changed']::text[]
  )
);

create index if not exists project_slack_channels_destination_idx on public.project_slack_channels (destination_id);
create index if not exists project_slack_channels_created_by_idx on public.project_slack_channels (created_by);
create index if not exists project_slack_channels_updated_by_idx on public.project_slack_channels (updated_by);

alter table public.project_slack_channels enable row level security;
revoke all on public.project_slack_channels from anon, authenticated;
select public.alhc_revoke_anon_grants(array['project_slack_channels']);
select public.alhc_revoke_client_truncate(array['project_slack_channels']);

comment on table public.project_slack_channels is
  'Dec 3 batch 47 (note 16): the Slack channel a project''s activity posts to, which kinds of activity, and '
  'whether each task gets one thread. No client access: read through project_slack_channel(), written by '
  'set_project_slack_channel() / clear_project_slack_channel() (the project''s Owners).';

create trigger project_slack_channels_set_updated_at
  before update on public.project_slack_channels
  for each row execute function public.set_updated_at();

-- 3. slack_task_threads: the Slack thread of a task in a channel -------------------------------------------

create table if not exists public.slack_task_threads (
  thread_key text primary key,
  task_id uuid not null references public.tasks (id),
  project_id uuid not null references public.projects (id),
  slack_channel_id text not null,
  thread_ts text not null,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint slack_task_threads_key_check check (thread_key ~ '^[0-9a-f-]{36}:[A-Z0-9]{6,30}$'),
  constraint slack_task_threads_channel_check check (slack_channel_id ~ '^[A-Z0-9]{6,30}$'),
  constraint slack_task_threads_ts_check check (thread_ts ~ '^[0-9]{1,20}\.[0-9]{1,20}$')
);

create unique index if not exists slack_task_threads_channel_ts_idx on public.slack_task_threads (slack_channel_id, thread_ts);
create index if not exists slack_task_threads_task_idx on public.slack_task_threads (task_id);
create index if not exists slack_task_threads_project_idx on public.slack_task_threads (project_id);

alter table public.slack_task_threads enable row level security;
revoke all on public.slack_task_threads from anon, authenticated;
select public.alhc_revoke_anon_grants(array['slack_task_threads']);
select public.alhc_revoke_client_truncate(array['slack_task_threads']);

comment on table public.slack_task_threads is
  'Dec 3 batch 47 (note 16): the first channel post about a task (its card) is the thread later activity '
  'replies in. Written only by complete_integration_outbox from the drain''s answer; no client access.';

-- 4. Reading and setting a project's channel ---------------------------------------------------------------

-- Whether the caller may connect / change the project's channel (its Owners; an archived project caps
-- everyone at Viewer). The app asks before it calls Slack.
create or replace function public.can_manage_project_slack(target_project uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(public.has_project_role(target_project, 'admin'), false);
$$;

revoke all on function public.can_manage_project_slack(uuid) from public, anon;
grant execute on function public.can_manage_project_slack(uuid) to authenticated;

-- The project's channel for its members (Viewers and up); null when none is connected or the caller isn't
-- a member. Names and ids only, never a token.
create or replace function public.project_slack_channel(target_project uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  if not public.has_project_role(target_project, 'viewer') then
    return null;
  end if;
  select jsonb_build_object(
      'channel', jsonb_build_object(
        'id', d.slack_channel_id, 'name', d.name, 'is_private', d.is_private, 'destination_id', d.id
      ),
      'events', to_jsonb(c.events),
      'threaded', c.threaded,
      'connected', exists (
        select 1 from public.slack_connections sc where sc.workspace_id = d.workspace_id and sc.deleted_at is null
      ),
      'created_at', c.created_at
    ) into result
  from public.project_slack_channels c
  join public.slack_destinations d on d.id = c.destination_id and d.deleted_at is null
  where c.project_id = target_project and c.deleted_at is null;
  return result;
end;
$$;

revoke all on function public.project_slack_channel(uuid) from public, anon;
grant execute on function public.project_slack_channel(uuid) to authenticated;

-- Connects a channel to the project, or (channel null) changes what the connected one posts. channel is
-- {"destination_id"}: a channel the workspace's app already lists (a channel the app just made is listed
-- first by register_project_slack_channel, service role only, from Slack's own answer). Never a channel id,
-- name, or privacy typed by the caller: slack_destinations are shared by the whole workspace (every
-- project's picker, every automation), and only workspace admins (and Slack's own answers) change them.
-- events null keeps the current list (every kind for a new connection); threaded null keeps the setting.
create or replace function public.set_project_slack_channel(
  target_project uuid,
  channel jsonb default null,
  events text[] default null,
  threaded boolean default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  ws uuid;
  current_row public.project_slack_channels;
  dest public.slack_destinations;
  all_events constant text[] := array['task_created', 'assigned', 'completed', 'comment', 'approval_sent', 'approval_decided', 'due_changed'];
  clean_events text[];
begin
  if not public.has_project_role(target_project, 'admin') then
    raise exception 'Only the project''s Owners connect a Slack channel' using errcode = 'insufficient_privilege';
  end if;
  select p.workspace_id into ws from public.projects p where p.id = target_project and p.deleted_at is null;
  if ws is null then
    raise exception 'Project not found' using errcode = 'no_data_found';
  end if;
  if not exists (select 1 from public.slack_connections sc where sc.workspace_id = ws and sc.deleted_at is null) then
    raise exception 'Slack isn''t connected. A workspace admin connects it in Admin console → Integrations.'
      using errcode = 'check_violation';
  end if;

  select * into current_row from public.project_slack_channels c
  where c.project_id = target_project and c.deleted_at is null;

  if events is not null then
    if exists (select 1 from unnest(events) e where e is null or not (e = any (all_events))) then
      raise exception 'Unknown kind of activity' using errcode = 'check_violation';
    end if;
    -- Each kind once, in the usual order.
    select coalesce(array_agg(a.e order by a.n), '{}'::text[]) into clean_events
    from unnest(all_events) with ordinality a (e, n)
    where a.e = any (events);
  end if;

  if channel is null then
    if current_row.project_id is null then
      raise exception 'Pick a Slack channel first' using errcode = 'no_data_found';
    end if;
    select * into dest from public.slack_destinations d where d.id = current_row.destination_id;
  elsif jsonb_typeof(channel) <> 'object' then
    raise exception 'Pick a Slack channel' using errcode = 'check_violation';
  elsif channel ? 'destination_id' then
    select * into dest from public.slack_destinations d
    where d.id = nullif(channel ->> 'destination_id', '')::uuid
      and d.workspace_id = ws and d.kind = 'channel' and d.deleted_at is null;
    if dest.id is null then
      raise exception 'That Slack channel isn''t connected' using errcode = 'no_data_found';
    end if;
  else
    raise exception 'Pick a Slack channel the workspace''s app lists' using errcode = 'check_violation';
  end if;

  insert into public.project_slack_channels as c (project_id, destination_id, events, threaded, created_by, updated_by)
  values (
    target_project,
    dest.id,
    coalesce(clean_events, current_row.events, all_events),
    coalesce(threaded, current_row.threaded, true),
    auth.uid(),
    auth.uid()
  )
  on conflict (project_id) do update set
    destination_id = excluded.destination_id,
    events = excluded.events,
    threaded = excluded.threaded,
    updated_by = excluded.updated_by,
    -- A channel connected again after it was taken off counts as new.
    created_by = case when c.deleted_at is null then c.created_by else excluded.created_by end,
    created_at = case when c.deleted_at is null then c.created_at else now() end,
    deleted_at = null;

  return public.project_slack_channel(target_project);
end;
$$;

revoke all on function public.set_project_slack_channel(uuid, jsonb, text[], boolean) from public, anon;
grant execute on function public.set_project_slack_channel(uuid, jsonb, text[], boolean) to authenticated;

-- Lists a channel the app just made (conversations.create) as a workspace destination, from Slack's own
-- answer, so set_project_slack_channel can connect it by destination_id. Service role only: the server action
-- calls it after the person's own context said they're one of the project's Owners and Slack made the
-- channel; it checks that person's role again here. Answers the destination's id.
create or replace function public.register_project_slack_channel(
  target_project uuid,
  acting_profile uuid,
  channel jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  ws uuid;
  dest_id uuid;
  channel_id text := channel ->> 'id';
  channel_name text := btrim(regexp_replace(coalesce(channel ->> 'name', ''), '^#', ''));
begin
  if acting_profile is null or not public.profile_is_allowlisted(acting_profile)
    or public.project_role_rank(coalesce(public.profile_project_role(acting_profile, target_project), 'none'))
       < public.project_role_rank('admin') then
    raise exception 'Only the project''s Owners connect a Slack channel' using errcode = 'insufficient_privilege';
  end if;
  select p.workspace_id into ws from public.projects p where p.id = target_project and p.deleted_at is null;
  if ws is null then
    raise exception 'Project not found' using errcode = 'no_data_found';
  end if;
  if not exists (select 1 from public.slack_connections sc where sc.workspace_id = ws and sc.deleted_at is null) then
    raise exception 'Slack isn''t connected' using errcode = 'check_violation';
  end if;
  if jsonb_typeof(channel) is distinct from 'object' or channel_id is null or channel_id !~ '^[A-Z0-9]{6,30}$' then
    raise exception 'That isn''t a Slack channel id' using errcode = 'check_violation';
  end if;
  if char_length(channel_name) not between 1 and 100 then
    raise exception 'Name the Slack channel' using errcode = 'check_violation';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('alhc.slack_destination:' || ws::text || ':' || channel_id, 0));
  select d.id into dest_id from public.slack_destinations d
  where d.workspace_id = ws and d.kind = 'channel' and d.slack_channel_id = channel_id and d.deleted_at is null;
  if dest_id is null then
    insert into public.slack_destinations (workspace_id, kind, slack_channel_id, name, is_private, created_by)
    values (ws, 'channel', channel_id, channel_name, coalesce((channel ->> 'is_private')::boolean, false), acting_profile)
    returning id into dest_id;
  else
    -- Slack's own answer about the channel (as Refresh channels would read it).
    update public.slack_destinations d
    set name = channel_name, is_private = coalesce((channel ->> 'is_private')::boolean, d.is_private), updated_at = now()
    where d.id = dest_id;
  end if;
  return dest_id;
end;
$$;

revoke all on function public.register_project_slack_channel(uuid, uuid, jsonb) from public, anon, authenticated;
select public.alhc_revoke_anon_execute(array['register_project_slack_channel(uuid, uuid, jsonb)']);
grant execute on function public.register_project_slack_channel(uuid, uuid, jsonb) to service_role;

-- Stops the project posting to its channel (the channel and its threads stay in Slack).
create or replace function public.clear_project_slack_channel(target_project uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_project_role(target_project, 'admin') then
    raise exception 'Only the project''s Owners connect a Slack channel' using errcode = 'insufficient_privilege';
  end if;
  update public.project_slack_channels
  set deleted_at = now(), updated_by = auth.uid()
  where project_id = target_project and deleted_at is null;
end;
$$;

revoke all on function public.clear_project_slack_channel(uuid) from public, anon;
grant execute on function public.clear_project_slack_channel(uuid) to authenticated;

-- 5. What a post says --------------------------------------------------------------------------------------

-- One line of mrkdwn about an activity (values Slack-escaped; task links behind the alhc-link marker the
-- drain resolves to the signed-in task link).
create or replace function public.slack_activity_line(
  target_task uuid,
  root_task uuid,
  event text,
  actor uuid,
  data jsonb,
  target_project uuid
)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  who text;
  what text;
  person text;
  round_text text;
  body text;
  due date;
begin
  select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into who
  from public.profiles p where p.id = actor;
  who := coalesce(
    who,
    nullif(data ->> 'actor_name', ''),
    case when coalesce(data ->> 'rule_name', '') <> '' then 'Automation “' || (data ->> 'rule_name') || '”' end,
    'An automation'
  );
  who := '*' || public.slack_escape(left(who, 200)) || '*';
  what := case when target_task = root_task then 'this task'
    else 'subtask ' || public.slack_task_link(target_task, target_project) end;
  round_text := case when coalesce(data ->> 'round_number', '') ~ '^[0-9]{1,6}$'
    then ' (round ' || (data ->> 'round_number') || ')' else '' end;

  if event = 'task_created' then
    return case when target_task = root_task then who || ' created this task'
      else who || ' added ' || what end;
  elsif event = 'assigned' then
    if coalesce(data ->> 'assignee_id', '') ~ '^[0-9a-f-]{36}$' then
      select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into person
      from public.profiles p where p.id = (data ->> 'assignee_id')::uuid;
    end if;
    if actor is not null and (data ->> 'assignee_id') = actor::text then
      return who || ' took ' || what;
    end if;
    return who || ' assigned ' || what || ' to *' || public.slack_escape(left(coalesce(person, 'someone'), 200)) || '*';
  elsif event = 'completed' then
    return who || ' completed ' || what;
  elsif event = 'comment' then
    body := left(btrim(coalesce(data ->> 'body', '')), 1000);
    if char_length(btrim(coalesce(data ->> 'body', ''))) > 1000 then
      body := body || '…';
    end if;
    return who || ' commented'
      || case when target_task = root_task then '' else ' on ' || what end
      || ':' || chr(10) || '>' || replace(public.slack_escape(body), chr(10), chr(10) || '>');
  elsif event = 'approval_sent' then
    return who || ' sent ' || what || ' for approval' || round_text;
  elsif event = 'approval_decided' then
    return case data ->> 'status'
      when 'approved' then who || ' approved ' || what || round_text
      when 'changes_requested' then who || ' requested changes on ' || what || round_text
      else who || ' rejected ' || what || round_text
    end;
  elsif event = 'due_changed' then
    if coalesce(data ->> 'to', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      due := (data ->> 'to')::date;
      return who || ' set the due date of ' || what || ' to ' || to_char(due, 'Mon FMDD, YYYY');
    end if;
    return who || ' removed the due date of ' || what;
  end if;
  return who || ' updated ' || what;
end;
$$;

revoke all on function public.slack_activity_line(uuid, uuid, text, uuid, jsonb, uuid) from public, anon, authenticated;

-- The chat.postMessage body: the first post of a thread (or every post when the project doesn't thread) is a
-- card about the top-level task with the line on top; replies are the line alone.
create or replace function public.slack_activity_payload(
  root_task uuid,
  target_task uuid,
  event text,
  actor uuid,
  data jsonb,
  target_project uuid,
  is_root boolean
)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  line text := public.slack_activity_line(target_task, root_task, event, actor, coalesce(data, '{}'::jsonb), target_project);
begin
  if is_root then
    return public.slack_block_payload(line, root_task, target_project);
  end if;
  return jsonb_build_object('text', line);
end;
$$;

revoke all on function public.slack_activity_payload(uuid, uuid, text, uuid, jsonb, uuid, boolean) from public, anon, authenticated;

-- 6. Queueing project activity -----------------------------------------------------------------------------

-- One integration_outbox row per distinct live channel among the top-level task's projects that posts this
-- kind of activity. Called by the activity triggers below (and by any later feature with a new kind: extend
-- the events CHECKs and SLACK_ACTIVITY_EVENTS in packages/core/src/slack-channels.ts together).
create or replace function public.queue_project_slack_activity(target_task uuid, event text, actor uuid, data jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  t public.tasks;
  root public.tasks;
  target record;
  token text;
  key_text text;
  thread text;
  is_root boolean;
  body jsonb;
  queued integer := 0;
begin
  if public.import_context_id() is not null or public.copy_context_id() is not null then
    return 0;
  end if;
  if event is null or event not in ('task_created', 'assigned', 'completed', 'comment', 'approval_sent', 'approval_decided', 'due_changed') then
    return 0;
  end if;
  -- Most writes happen where no project has a channel: stop before reading anything else.
  if not exists (select 1 from public.project_slack_channels c where c.deleted_at is null) then
    return 0;
  end if;
  select * into t from public.tasks where id = target_task;
  if t.id is null or t.deleted_at is not null then
    return 0;
  end if;
  select * into root from public.tasks where id = coalesce(t.root_task_id, t.id);
  if root.id is null or root.deleted_at is not null or root.home_project_id is null then
    return 0;
  end if;

  for target in
    select distinct on (d.slack_channel_id)
      tp.project_id, d.slack_channel_id, d.name, c.threaded, p.workspace_id
    from public.task_projects tp
    join public.projects p on p.id = tp.project_id and p.deleted_at is null and p.archived_at is null
    join public.project_slack_channels c on c.project_id = tp.project_id and c.deleted_at is null and event = any (c.events)
    join public.slack_destinations d on d.id = c.destination_id and d.deleted_at is null
      and d.kind = 'channel' and d.workspace_id = p.workspace_id
    where tp.task_id = root.id and tp.deleted_at is null
    order by d.slack_channel_id, tp.created_at, tp.project_id
  loop
    select sc.bot_token into token from public.slack_connections sc
    where sc.workspace_id = target.workspace_id and sc.deleted_at is null;
    continue when token is null;

    key_text := case when target.threaded then root.id::text || ':' || target.slack_channel_id end;
    thread := null;
    if key_text is not null then
      select th.thread_ts into thread from public.slack_task_threads th
      where th.thread_key = key_text and th.deleted_at is null;
    end if;
    -- The card goes first; anything queued while it waits becomes a reply (the claim adds its thread).
    is_root := key_text is null or (thread is null and not exists (
      select 1 from public.integration_outbox o
      where o.slack_thread_key = key_text and o.deleted_at is null
        and o.status in ('pending', 'sending')
    ));
    body := public.slack_activity_payload(root.id, t.id, event, actor, data, target.project_id, is_root)
      || jsonb_build_object('channel', target.slack_channel_id, 'unfurl_links', false, 'unfurl_media', false);
    if thread is not null then
      body := body || jsonb_build_object('thread_ts', thread);
    end if;

    insert into public.integration_outbox (
      channel, project_id, task_id, target_url, target_hint, headers, payload, slack_thread_key, slack_activity, created_at
    ) values (
      'slack', target.project_id, t.id, 'https://slack.com/api/chat.postMessage', '#' || target.name,
      jsonb_build_object('Authorization', 'Bearer ' || token), body, key_text, event,
      -- Rows of one thread are claimed in this order, so several in one transaction keep theirs.
      clock_timestamp()
    );
    queued := queued + 1;
  end loop;
  return queued;
end;
$$;

revoke all on function public.queue_project_slack_activity(uuid, text, uuid, jsonb) from public, anon, authenticated;

-- 7. The activity triggers ---------------------------------------------------------------------------------

-- Task stories: created, assigned, completed, due date changes. Deferred to commit so a new task's card sees
-- it fully built (its projects, name, assignee, and due date are often set after the insert); assignments
-- and due dates set in the transaction that made the task are on that card already.
create or replace function public.on_task_story_slack()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  event text := case new.kind
    when 'created' then 'task_created'
    when 'assigned' then 'assigned'
    when 'completed' then 'completed'
    when 'due_changed' then 'due_changed'
  end;
begin
  if event is null or new.data ? 'import' then
    return null;
  end if;
  if event in ('assigned', 'due_changed')
     and exists (select 1 from public.tasks t where t.id = new.task_id and t.created_at = now()) then
    return null;
  end if;
  begin
    perform public.queue_project_slack_activity(new.task_id, event, new.actor_id, new.data);
  exception when others then
    -- A Slack post must never stop a task change.
    raise warning 'Slack channel post skipped (%)', sqlstate;
  end;
  return null;
end;
$$;

revoke all on function public.on_task_story_slack() from public, anon, authenticated;

create constraint trigger task_stories_zz_slack_activity
  after insert on public.task_stories
  deferrable initially deferred
  for each row execute function public.on_task_story_slack();

-- Comments (people's, automations', emailed replies, review outcomes). Deferred like the stories, so posts
-- of one transaction keep the order things happened in; a comment removed before the commit posts nothing.
create or replace function public.on_comment_slack()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if btrim(coalesce(new.body, '')) = ''
     or not exists (select 1 from public.comments c where c.id = new.id and c.deleted_at is null) then
    return null;
  end if;
  begin
    perform public.queue_project_slack_activity(new.task_id, 'comment', new.author_id, jsonb_build_object(
      'body', new.body,
      'actor_name', new.email_address,
      'rule_name', (select r.name from public.rules r where r.id = new.rule_id)
    ));
  exception when others then
    raise warning 'Slack channel post skipped (%)', sqlstate;
  end;
  return null;
end;
$$;

revoke all on function public.on_comment_slack() from public, anon, authenticated;

create constraint trigger comments_after_insert_zzz_slack
  after insert on public.comments
  deferrable initially deferred
  for each row execute function public.on_comment_slack();

-- Approval rounds: sent, and decided (approved, changes requested, rejected). Deferred too.
create or replace function public.on_approval_round_slack()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    if tg_op = 'INSERT' then
      perform public.queue_project_slack_activity(new.task_id, 'approval_sent', new.sent_by,
        jsonb_build_object('round_number', new.round_number));
    elsif old.status = 'pending' and new.status in ('approved', 'changes_requested', 'rejected') then
      perform public.queue_project_slack_activity(new.task_id, 'approval_decided', new.decided_by,
        jsonb_build_object('round_number', new.round_number, 'status', new.status));
    end if;
  exception when others then
    raise warning 'Slack channel post skipped (%)', sqlstate;
  end;
  return null;
end;
$$;

revoke all on function public.on_approval_round_slack() from public, anon, authenticated;

create constraint trigger approval_rounds_zz_slack_sent
  after insert on public.approval_rounds
  deferrable initially deferred
  for each row execute function public.on_approval_round_slack();

create constraint trigger approval_rounds_zz_slack_decided
  after update of status on public.approval_rounds
  deferrable initially deferred
  for each row execute function public.on_approval_round_slack();

-- 8. Patches: one thread at a time, its ts added at claim, recorded at completion ---------------------------

select public.alhc_patch_function(
  'public.claim_integration_outbox(integer, uuid)'::regprocedure,
  '  set status = ''sending'', attempts = o.attempts + 1',
  '  set status = ''sending'', attempts = o.attempts + 1,
      -- Dec 3 batch 47: a reply of a task''s Slack thread posts into it once the first post landed.
      payload = case when o.slack_thread_key is null or o.payload ? ''thread_ts'' then o.payload
        else o.payload || coalesce((
          select jsonb_build_object(''thread_ts'', t.thread_ts) from public.slack_task_threads t
          where t.thread_key = o.slack_thread_key and t.deleted_at is null
        ), ''{}''::jsonb) end',
  '      and c.attempts < c.max_attempts',
  '      and c.attempts < c.max_attempts
      -- Dec 3 batch 47: rows of one Slack thread go one at a time, oldest first.
      and (c.slack_thread_key is null or not exists (
        select 1 from public.integration_outbox e
        where e.slack_thread_key = c.slack_thread_key and e.deleted_at is null
          and e.status in (''pending'', ''sending'') and e.id <> c.id
          and (e.created_at, e.id) < (c.created_at, c.id)
          and e.attempts < e.max_attempts
      ))'
);

select public.alhc_patch_function(
  'public.complete_integration_outbox(uuid, text, jsonb, text)'::regprocedure,
  '  returning * into row_after;',
  '  returning * into row_after;

  -- Dec 3 batch 47: the first post of a task''s Slack thread; later posts reply in it.
  if row_after.status = ''sent'' and row_after.slack_thread_key is not null and not (row_after.payload ? ''thread_ts'')
     and coalesce(response -> ''slack'' ->> ''ts'', '''') ~ ''^[0-9]{1,20}\.[0-9]{1,20}$''
     and coalesce(response -> ''slack'' ->> ''channel'', '''') ~ ''^[A-Z0-9]{6,30}$'' then
    insert into public.slack_task_threads (thread_key, task_id, project_id, slack_channel_id, thread_ts)
    values (row_after.slack_thread_key, split_part(row_after.slack_thread_key, '':'', 1)::uuid, row_after.project_id,
      response -> ''slack'' ->> ''channel'', response -> ''slack'' ->> ''ts'')
    on conflict (thread_key) do nothing;
  end if;',
  '  if row_after.status = ''failed'' and row_after.task_id is not null then',
  '  if row_after.status = ''failed'' and row_after.task_id is not null and row_after.slack_activity is null then'
);

select public.alhc_patch_function(
  'public.list_integration_deliveries(uuid, integer)'::regprocedure,
  '    o.rule_id, ru.name, o.target_hint,',
  '    o.rule_id, coalesce(ru.name, case when o.slack_activity is not null then ''Project channel'' end), o.target_hint,'
);

select public.alhc_revoke_anon_execute(array[
  'can_manage_project_slack(uuid)',
  'project_slack_channel(uuid)',
  'set_project_slack_channel(uuid, jsonb, text[], boolean)',
  'clear_project_slack_channel(uuid)',
  'slack_activity_line(uuid, uuid, text, uuid, jsonb, uuid)',
  'slack_activity_payload(uuid, uuid, text, uuid, jsonb, uuid, boolean)',
  'queue_project_slack_activity(uuid, text, uuid, jsonb)',
  'on_task_story_slack()',
  'on_comment_slack()',
  'on_approval_round_slack()'
]);
