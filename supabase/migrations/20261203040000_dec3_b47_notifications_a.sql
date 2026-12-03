-- Dec 3 batch 47, slice S4: notifications (Avi's notes 3 and 12). Additive only: new tables, new functions,
-- one new trigger, and asserted patches of existing functions. No object or row is removed and there is no tail.
--
--   1. A new settings kind, "Someone asks you to approve" (approval_request). Approval requests, reminders, and
--      (new) "you were made an approver" count as approval_request; approval decisions stay "approval". The old
--      notification_settings table pins its kinds with a CHECK, so channel-aware switches live in a new table,
--      notification_preferences (kind validated by notification_kind_known(), channel inbox | email | slack). A
--      person's old Approvals choice was copied once onto the new kind (both channels); after that the two are
--      separate switches, so turning off Approval decisions never turns off Someone asks you to approve.
--   2. Approvers hear about it when they're made an approver (task_approvers insert on an approval task with no
--      pending round): one Inbox item kind approval_requested with data.event = 'approver_added'. Never for the
--      person who set it up (notify_with skips the actor), imports, copies, or a repeating task's next occurrence.
--      When a round starts, approvers keep getting the round's request (on_approval_insert, unchanged).
--   3. Mutes: notification_mutes (a task — with its subtasks — or a project, per person) and THE one check every
--      channel uses, notification_muted(). The Inbox, notification emails, comment emails, and digests call it;
--      Slack and reminders use notification_should_send().
--   4. Mute links in emails: notification_mute_links keeps only a hash of a database-made token for 7 days; the
--      signed-in confirm page reads it (notification_mute_link_info) and only its button acts
--      (use_notification_mute_link).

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

-- 1. Notification kinds and channel-aware switches -----------------------------------------------------------

-- The kinds Settings → Notifications knows. A new kind later = create or replace this function (no CHECK).
create or replace function public.notification_kind_known(kind text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(kind in (
    'assigned', 'mention', 'comment', 'completed', 'approval_request', 'approval', 'message', 'status_update',
    'field_change', 'rule'
  ), false);
$$;

revoke all on function public.notification_kind_known(text) from public, anon;
grant execute on function public.notification_kind_known(text) to authenticated, service_role;

create table public.notification_preferences (
  profile_id uuid not null default auth.uid() references public.profiles (id),
  kind text not null,
  channel text not null constraint notification_preferences_channel_check check (channel in ('inbox', 'email', 'slack')),
  enabled boolean not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (profile_id, kind, channel)
);

comment on table public.notification_preferences is
  'Dec 3 batch 47: a person''s switch per notification kind and channel (inbox, email, slack); own rows only. '
  'Read by notification_wanted() before the older notification_settings row and the defaults. Written through '
  'set_notification_setting() (approval_request and every Slack switch land here).';

alter table public.notification_preferences enable row level security;
select public.alhc_revoke_anon_grants(array['notification_preferences']);
select public.alhc_revoke_client_truncate(array['notification_preferences']);
revoke all on public.notification_preferences from authenticated;

create trigger notification_preferences_set_updated_at
  before update on public.notification_preferences
  for each row execute function public.set_updated_at();

-- Runs as the caller: a row belongs to the person who writes it, names a known kind, and never moves. The comment
-- email switch is profiles.email_comments (never a row here).
create or replace function public.guard_notification_preference()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if public.is_client_role() then
    if tg_op = 'INSERT' then
      new.profile_id := auth.uid();
      new.created_at := now();
    elsif new.profile_id <> old.profile_id or new.kind <> old.kind or new.channel <> old.channel
       or new.created_at <> old.created_at then
      raise exception 'Only the switch can change' using errcode = 'insufficient_privilege';
    end if;
  end if;
  if not public.notification_kind_known(new.kind) then
    raise exception 'Unknown notification kind' using errcode = 'check_violation';
  end if;
  if new.kind = 'comment' and new.channel = 'email' then
    raise exception 'The comment email switch is on your profile' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_notification_preference() from public, anon;
grant execute on function public.guard_notification_preference() to authenticated;

create trigger notification_preferences_05_guard
  before insert or update on public.notification_preferences
  for each row execute function public.guard_notification_preference();

create policy notification_preferences_select_own on public.notification_preferences
  for select to authenticated
  using (profile_id = (select auth.uid()) and (select public.is_allowlisted()));
create policy notification_preferences_insert_own on public.notification_preferences
  for insert to authenticated
  with check (profile_id = (select auth.uid()) and (select public.is_allowlisted()));
create policy notification_preferences_update_own on public.notification_preferences
  for update to authenticated
  using (profile_id = (select auth.uid()) and (select public.is_allowlisted()))
  with check (profile_id = (select auth.uid()) and (select public.is_allowlisted()));

-- Approval requests (and reminders, and "made you an approver") are their own kind; decisions stay "approval".
select public.alhc_patch_function(
  'public.notification_category(text, jsonb)'::regprocedure,
  $old$    when 'approval_requested' then 'approval'
$old$,
  $new$    when 'approval_requested' then 'approval_request'
$new$
);

-- The new table first; then the older row; then the defaults. Slack is off unless someone turned it on.
-- approval_request has no older row: it never reads the old Approvals switch (that row is about decisions now),
-- so it defaults on in the Inbox unless its own row was turned off. Old Approvals choices are copied once below.
select public.alhc_patch_function(
  'public.notification_wanted(uuid, text, text)'::regprocedure,
  $old$  select case
    when channel = 'email' and category = 'comment' then$old$,
  $new$  select coalesce(
    (select np.enabled from public.notification_preferences np
      where np.profile_id = target_profile and np.kind = notification_wanted.category
        and np.channel = notification_wanted.channel),
    case
    when channel = 'slack' then false
    when channel = 'email' and category = 'comment' then$new$,
  $old$  end;$old$,
  $new$  end);$new$
);

-- One time: a choice someone made on the old Approvals row (before requests had their own kind) carries over to
-- Someone asks you to approve, per channel. From here on the two switches are independent.
insert into public.notification_preferences (profile_id, kind, channel, enabled)
select s.profile_id, 'approval_request', 'inbox', s.inbox
  from public.notification_settings s
 where s.kind = 'approval' and s.inbox is not null
on conflict on constraint notification_preferences_pkey do nothing;
insert into public.notification_preferences (profile_id, kind, channel, enabled)
select s.profile_id, 'approval_request', 'email', s.email
  from public.notification_settings s
 where s.kind = 'approval' and s.email is not null
on conflict on constraint notification_preferences_pkey do nothing;

select public.alhc_patch_function(
  'public.set_notification_setting(text, text, boolean)'::regprocedure,
  $old$  if category is null or category not in (
    'assigned', 'mention', 'comment', 'completed', 'approval', 'message', 'status_update', 'field_change', 'rule'
  ) then$old$,
  $new$  if category is null or not public.notification_kind_known(category) then$new$,
  $old$  if channel = 'email' and category = 'comment' then
    update$old$,
  $new$  if channel = 'slack' or category = 'approval_request' then
    -- Dec 3 batch 47: the new kind and every Slack switch live in notification_preferences.
    if channel not in ('inbox', 'email', 'slack') then
      raise exception 'Unknown channel' using errcode = 'check_violation';
    end if;
    insert into public.notification_preferences (profile_id, kind, channel, enabled)
    values (auth.uid(), category, channel, enabled)
    on conflict on constraint notification_preferences_pkey do update set enabled = excluded.enabled;
  elsif channel = 'email' and category = 'comment' then
    update$new$
);

-- 2. Mutes ------------------------------------------------------------------------------------------------

create table public.notification_mutes (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null default auth.uid() references public.profiles (id),
  scope text not null constraint notification_mutes_scope_check check (scope in ('task', 'project')),
  task_id uuid references public.tasks (id),
  project_id uuid references public.projects (id),
  source text not null default 'settings'
    constraint notification_mutes_source_check check (source in ('inbox', 'email', 'slack', 'settings')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  -- The target may become null later (the Trash purge clears references of rows that stay); a mute without a
  -- target matches nothing.
  constraint notification_mutes_target_check check (
    (scope = 'task' and project_id is null) or (scope = 'project' and task_id is null)
  )
);

comment on table public.notification_mutes is
  'Dec 3 batch 47: a person turned off notifications about one task (and its subtasks) or one project, on every '
  'channel (Inbox, notification and comment emails, digests, Slack). Own rows only; removal (deleted_at) is final '
  'for the row. Checked by notification_muted().';

create unique index notification_mutes_task_active_idx
  on public.notification_mutes (profile_id, task_id) where deleted_at is null and scope = 'task';
create unique index notification_mutes_project_active_idx
  on public.notification_mutes (profile_id, project_id) where deleted_at is null and scope = 'project';
create index notification_mutes_profile_active_idx on public.notification_mutes (profile_id) where deleted_at is null;
create index notification_mutes_task_idx on public.notification_mutes (task_id);
create index notification_mutes_project_idx on public.notification_mutes (project_id);

alter table public.notification_mutes enable row level security;
select public.alhc_revoke_anon_grants(array['notification_mutes']);
select public.alhc_revoke_client_truncate(array['notification_mutes']);
revoke all on public.notification_mutes from authenticated;

create trigger notification_mutes_set_updated_at
  before update on public.notification_mutes
  for each row execute function public.set_updated_at();

-- Runs as the caller: a person mutes only what they can open, for themselves, at most 500 at a time; the only
-- change afterwards is removing it (final).
create or replace function public.guard_notification_mute()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not public.is_client_role() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.profile_id := auth.uid();
    new.created_at := now();
    new.updated_at := now();
    new.deleted_at := null;
    if new.scope = 'task' then
      if new.task_id is null or not public.has_task_role(new.task_id, 'viewer') then
        raise exception 'Task not found' using errcode = 'no_data_found';
      end if;
    elsif new.scope = 'project' then
      if new.project_id is null or not public.has_project_role(new.project_id, 'viewer') then
        raise exception 'Project not found' using errcode = 'no_data_found';
      end if;
    end if;
    if (select count(*) from public.notification_mutes m where m.profile_id = new.profile_id and m.deleted_at is null) >= 500 then
      raise exception 'You''ve turned off 500 tasks and projects already. Remove some in Settings → Notifications.'
        using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if old.deleted_at is not null then
    raise exception 'This was already turned back on' using errcode = 'check_violation';
  end if;
  if new.profile_id <> old.profile_id or new.scope <> old.scope
     or new.task_id is distinct from old.task_id or new.project_id is distinct from old.project_id
     or new.source <> old.source or new.created_at <> old.created_at or new.deleted_at is null then
    raise exception 'Only removing it can change' using errcode = 'insufficient_privilege';
  end if;
  new.deleted_at := now();
  return new;
end;
$$;

revoke all on function public.guard_notification_mute() from public, anon;
grant execute on function public.guard_notification_mute() to authenticated;

create trigger notification_mutes_05_guard
  before insert or update on public.notification_mutes
  for each row execute function public.guard_notification_mute();

create policy notification_mutes_select_own on public.notification_mutes
  for select to authenticated
  using (profile_id = (select auth.uid()) and (select public.is_allowlisted()));
create policy notification_mutes_insert_own_viewer on public.notification_mutes
  for insert to authenticated
  with check (profile_id = (select auth.uid()) and (select public.is_allowlisted()));
create policy notification_mutes_update_own on public.notification_mutes
  for update to authenticated
  using (profile_id = (select auth.uid()) and (select public.is_allowlisted()))
  with check (profile_id = (select auth.uid()) and (select public.is_allowlisted()));

-- THE mute check. True when the person has an active mute of the task, of a task above it (muting a task mutes
-- its subtasks), or of the project — the one given, or any project of the task's top-level task. `category` is
-- kept for later exemptions; every channel calls this (or one of the wrappers below).
create or replace function public.notification_muted(target_profile uuid, category text, target_task uuid, target_project uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select target_profile is not null
    and (target_task is not null or target_project is not null)
    and exists (select 1 from public.notification_mutes m0 where m0.profile_id = target_profile and m0.deleted_at is null)
    and (
      exists (
        with recursive up (id, parent_id, depth) as (
          select t.id, t.parent_task_id, 0 from public.tasks t where t.id = target_task
          union all
          select t.id, t.parent_task_id, up.depth + 1
          from public.tasks t join up on t.id = up.parent_id
          where up.depth < 10
        )
        select 1 from public.notification_mutes m join up on m.task_id = up.id
        where m.profile_id = target_profile and m.deleted_at is null and m.scope = 'task'
      )
      or exists (
        select 1 from public.notification_mutes m
        where m.profile_id = target_profile and m.deleted_at is null and m.scope = 'project'
          and m.project_id is not null
          and (
            m.project_id = target_project
            or exists (
              select 1 from public.tasks t
              join public.task_projects tp on tp.task_id = coalesce(t.root_task_id, t.id) and tp.deleted_at is null
              where t.id = target_task and tp.project_id = m.project_id
            )
          )
      )
    );
$$;

revoke all on function public.notification_muted(uuid, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.notification_muted(uuid, text, uuid, uuid) to service_role;

-- An inbox item's mute: its task, else its project (an item about a project, a project message, or a status
-- update). Access requests always arrive: an Owner must still see who asks to be added.
create or replace function public.inbox_item_muted(item public.inbox_items)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not coalesce(item.data ? 'access_request', false)
    and public.notification_muted(
      item.recipient_id,
      public.notification_category(item.kind, item.data),
      item.task_id,
      coalesce(
        item.project_id,
        (select m.project_id from public.project_messages m where m.id = item.message_id),
        (select u.project_id from public.project_status_updates u where u.id = item.status_update_id)
      )
    );
$$;

revoke all on function public.inbox_item_muted(public.inbox_items) from public, anon, authenticated;

-- For senders outside the Inbox (Slack direct messages, reminders): still in the workspace, wants this kind on
-- this channel, and hasn't muted it.
create or replace function public.notification_should_send(
  target_profile uuid, category text, target_task uuid, target_project uuid, channel text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select target_profile is not null
    and public.profile_is_allowlisted(target_profile)
    and public.notification_wanted(target_profile, category, channel)
    and not public.notification_muted(target_profile, category, target_task, target_project);
$$;

revoke all on function public.notification_should_send(uuid, text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.notification_should_send(uuid, text, uuid, uuid, text) to service_role;

-- Hooks: the Inbox (and the notification email queued with it) ...
select public.alhc_patch_function(
  'public.apply_notification_settings()'::regprocedure,
  $old$begin
  perform public.queue_notification_email(new);$old$,
  $new$begin
  -- Dec 3 batch 47: a muted task or project stores nothing and emails nothing.
  if public.inbox_item_muted(new) then
    return null;
  end if;
  perform public.queue_notification_email(new);$new$,
  -- Access requests always reach the Inbox: turning off Automation notifications (their kind, rule) never hides
  -- who asks to join a project (review F14).
  $old$  if not public.notification_wanted(new.recipient_id, public.notification_category(new.kind, new.data), 'inbox') then$old$,
  $new$  if not coalesce(new.data ? 'access_request', false)
     and not public.notification_wanted(new.recipient_id, public.notification_category(new.kind, new.data), 'inbox') then$new$
);

-- ... the send-time check of notification emails (muted after queueing; no longer an approver) ...
select public.alhc_patch_function(
  'public.notification_email_block_reason(uuid)'::regprocedure,
  $old$      then 'Not sent: the recipient turned off these emails'
$old$,
  $new$      then 'Not sent: the recipient turned off these emails'
    when not coalesce(o.payload -> 'data' ? 'access_request', false)
      and public.notification_muted(
        p.id, o.payload ->> 'category', nullif(o.payload ->> 'task_id', '')::uuid, nullif(o.payload ->> 'project_id', '')::uuid
      )
      then 'Not sent: the recipient muted this task or project'
    when o.payload -> 'data' ->> 'event' = 'approver_added' and not exists (
      select 1 from public.task_approvers a
      where a.task_id::text = o.payload ->> 'task_id' and a.profile_id = p.id and a.deleted_at is null
    ) then 'Not sent: no longer an approver of this task'
$new$
);

-- ... comment emails, when queued and when sent ...
select public.alhc_patch_function(
  'public.on_comment_email()'::regprocedure,
  $old$      and public.profile_task_role(p.id, new.task_id) is not null
    order by p.id$old$,
  $new$      and public.profile_task_role(p.id, new.task_id) is not null
      and not public.notification_muted(p.id, 'comment', new.task_id, null)
    order by p.id$new$
);

select public.alhc_patch_function(
  'public.comment_email_block_reason(uuid)'::regprocedure,
  $old$    ) then 'Not sent: the recipient turned off comment emails'
$old$,
  $new$    ) then 'Not sent: the recipient turned off comment emails'
    when public.notification_muted(p.id, 'comment', o.task_id, null)
      then 'Not sent: the recipient muted this task or project'
$new$
);

-- ... and the digest's Inbox part.
select public.alhc_patch_function(
  'public.digest_email_items(uuid)'::regprocedure,
  $old$    and public.inbox_item_readable(i)
  order by$old$,
  $new$    and public.inbox_item_readable(i)
    and not public.inbox_item_muted(i)
  order by$new$
);

select public.alhc_patch_function(
  'public.digest_has_items(uuid)'::regprocedure,
  $old$      and public.inbox_item_readable(i)
  ) into found_one;$old$,
  $new$      and public.inbox_item_readable(i)
      and not public.inbox_item_muted(i)
  ) into found_one;$new$
);

-- Turn off / turn back on (the Inbox's "…" menu, Settings → Notifications). Run as the caller through RLS and the
-- guard; muting what's already muted returns the existing mute.
create or replace function public.mute_notifications(
  mute_scope text, target_task uuid default null, target_project uuid default null, mute_source text default 'settings'
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  existing uuid;
  made boolean := false;
  label text;
begin
  if me is null or not public.is_allowlisted() then
    raise exception 'Sign in again to change your notifications' using errcode = 'insufficient_privilege';
  end if;
  if mute_scope = 'task' then
    if target_task is null then
      raise exception 'Choose a task' using errcode = 'check_violation';
    end if;
    target_project := null;
  elsif mute_scope = 'project' then
    if target_project is null then
      raise exception 'Choose a project' using errcode = 'check_violation';
    end if;
    target_task := null;
  else
    raise exception 'Turn off a task or a project' using errcode = 'check_violation';
  end if;
  if coalesce(mute_source, 'settings') not in ('inbox', 'email', 'slack', 'settings') then
    raise exception 'Unknown source' using errcode = 'check_violation';
  end if;

  select m.id into existing from public.notification_mutes m
  where m.profile_id = me and m.deleted_at is null and m.scope = mute_scope
    and m.task_id is not distinct from target_task and m.project_id is not distinct from target_project;
  if existing is null then
    begin
      insert into public.notification_mutes (scope, task_id, project_id, source)
      values (mute_scope, target_task, target_project, coalesce(mute_source, 'settings'))
      returning id into existing;
      made := true;
    exception when unique_violation then
      select m.id into existing from public.notification_mutes m
      where m.profile_id = me and m.deleted_at is null and m.scope = mute_scope
        and m.task_id is not distinct from target_task and m.project_id is not distinct from target_project;
    end;
  end if;
  label := case
    when mute_scope = 'task' then (select t.title from public.tasks t where t.id = target_task)
    else (select pr.name from public.projects pr where pr.id = target_project)
  end;
  return jsonb_build_object('mute_id', existing, 'scope', mute_scope, 'label', label, 'created', made);
end;
$$;

revoke all on function public.mute_notifications(text, uuid, uuid, text) from public, anon;
grant execute on function public.mute_notifications(text, uuid, uuid, text) to authenticated;

create or replace function public.unmute_notifications(target_mute uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_allowlisted() then
    raise exception 'Sign in again to change your notifications' using errcode = 'insufficient_privilege';
  end if;
  update public.notification_mutes m set deleted_at = now()
  where m.id = target_mute and m.deleted_at is null;
  if not found and not exists (select 1 from public.notification_mutes m where m.id = target_mute) then
    raise exception 'Not found' using errcode = 'no_data_found';
  end if;
end;
$$;

revoke all on function public.unmute_notifications(uuid) from public, anon;
grant execute on function public.unmute_notifications(uuid) to authenticated;

-- 3. Approvers hear when they're made an approver ---------------------------------------------------------

-- Runs at the end of the transaction that added the approver (a deferred trigger), so the setup is complete: how
-- they decide and the due date are saved, a round sent in the same transaction counts (its request is the one
-- notification), and an approver taken off again in the same transaction hears nothing.
create or replace function public.on_task_approver_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.task_approvers;
  t public.tasks;
  s public.task_approval_settings;
begin
  if tg_op = 'INSERT' then
    select * into a from public.task_approvers x where x.id = new.id;
    if not found or a.deleted_at is not null then
      return null;
    end if;
    select * into t from public.tasks x where x.id = a.task_id;
    if not found or t.deleted_at is not null or t.completed_at is not null or t.kind <> 'approval' then
      return null;
    end if;
    -- A repeating task's next occurrence carries its approvers over: they already knew.
    if t.created_at = now() and t.recurrence_seq > 1 then
      return null;
    end if;
    -- During a round the new approver gets that round's request instead (open_round_request).
    if exists (select 1 from public.approval_rounds r where r.task_id = a.task_id and r.status = 'pending') then
      return null;
    end if;
    select * into s from public.task_approval_settings x where x.task_id = a.task_id;
    -- notify_with skips whoever set it up, imports, copies, and people who can't open the task.
    perform public.notify_with(a.profile_id, a.task_id, 'approval_requested', null,
      jsonb_strip_nulls(jsonb_build_object('event', 'approver_added', 'mode', s.mode, 'due_on', s.due_on)));
  elsif old.deleted_at is null and new.deleted_at is not null then
    -- Taken off again later (a change of mind, or a setup that didn't finish): the note goes away.
    update public.inbox_items i
    set read_at = coalesce(i.read_at, now()), archived_at = coalesce(i.archived_at, now())
    where i.recipient_id = old.profile_id and i.task_id = old.task_id and i.kind = 'approval_requested'
      and i.data ->> 'event' = 'approver_added' and i.read_at is null;
  end if;
  return null;
end;
$$;

revoke all on function public.on_task_approver_change() from public, anon, authenticated;

create constraint trigger task_approvers_zz_added
  after insert on public.task_approvers
  deferrable initially deferred
  for each row execute function public.on_task_approver_change();

create trigger task_approvers_after_change
  after update of deleted_at on public.task_approvers
  for each row execute function public.on_task_approver_change();

-- 4. Mute links in emails (and Slack) ----------------------------------------------------------------------

create table public.notification_mute_links (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  token_hint text,
  profile_id uuid not null references public.profiles (id),
  task_id uuid references public.tasks (id),
  project_id uuid references public.projects (id),
  category text,
  channel text not null constraint notification_mute_links_channel_check check (channel in ('email', 'slack')),
  -- A plain reference (no foreign key): the log purge removes old outbox rows.
  source_email uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_used_at timestamptz
);

comment on table public.notification_mute_links is
  'Dec 3 batch 47: "Mute this task / project" links in notification and comment emails. Only a hash of the '
  'database-made token is kept; a link works for 7 days and only for its own person, signed in. No client access.';

create index notification_mute_links_profile_idx on public.notification_mute_links (profile_id);
create index notification_mute_links_task_idx on public.notification_mute_links (task_id);
create index notification_mute_links_project_idx on public.notification_mute_links (project_id);

alter table public.notification_mute_links enable row level security;
select public.alhc_revoke_anon_grants(array['notification_mute_links']);
select public.alhc_revoke_client_truncate(array['notification_mute_links']);
revoke all on public.notification_mute_links from authenticated;

-- The email drain (service role) makes a link per email; the plain token comes back once.
create or replace function public.create_notification_mute_link(
  target_profile uuid, target_task uuid, target_project uuid, link_category text, link_channel text, source_email uuid
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  token text;
begin
  if target_profile is null or (target_task is null and target_project is null)
     or link_channel not in ('email', 'slack') or not public.profile_is_allowlisted(target_profile) then
    return null;
  end if;
  token := 'alhc_mute_' || public.inbound_random_hex();
  insert into public.notification_mute_links (
    token_hash, token_hint, profile_id, task_id, project_id, category, channel, source_email, expires_at
  )
  values (
    public.inbound_token_hash(token), '…' || right(token, 4), target_profile, target_task, target_project,
    left(link_category, 40), link_channel, source_email, now() + interval '7 days'
  );
  return token;
end;
$$;

revoke all on function public.create_notification_mute_link(uuid, uuid, uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.create_notification_mute_link(uuid, uuid, uuid, text, text, uuid) to service_role;

-- The link's row for the signed-in caller, or why it can't be used. Internal.
create or replace function public.notification_mute_link_row(link_token text, out link public.notification_mute_links, out status text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  status := 'unknown';
  if auth.uid() is null or not public.is_allowlisted()
     or link_token is null or link_token !~ '^alhc_mute_[0-9a-f]{64}$' then
    return;
  end if;
  select * into link from public.notification_mute_links l where l.token_hash = public.inbound_token_hash(link_token);
  if not found then
    return;
  end if;
  if link.profile_id <> auth.uid() then
    status := 'other_person';
    link := null;
  elsif link.expires_at < now() then
    status := 'expired';
    link := null;
  else
    status := 'ok';
  end if;
end;
$$;

revoke all on function public.notification_mute_link_row(text) from public, anon, authenticated;

-- What the confirm page shows (opening it changes nothing). Only names the caller can still open.
create or replace function public.notification_mute_link_info(link_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  found_row record;
  l public.notification_mute_links;
  me uuid := auth.uid();
  task_json jsonb;
  project_json jsonb;
begin
  select * into found_row from public.notification_mute_link_row(link_token);
  if found_row.status <> 'ok' then
    return jsonb_build_object('status', found_row.status);
  end if;
  l := found_row.link;
  if l.task_id is not null and public.has_task_role(l.task_id, 'viewer') then
    select jsonb_build_object('id', t.id, 'title', t.title) into task_json
    from public.tasks t where t.id = l.task_id and t.deleted_at is null;
  end if;
  if l.project_id is not null and public.has_project_role(l.project_id, 'viewer') then
    select jsonb_build_object('id', pr.id, 'name', pr.name) into project_json
    from public.projects pr where pr.id = l.project_id and pr.deleted_at is null;
  end if;
  return jsonb_build_object(
    'status', 'ok',
    'task', task_json,
    'project', project_json,
    'category', l.category,
    'channel', l.channel,
    'expires_at', l.expires_at,
    'muted', jsonb_build_object(
      'task', task_json is not null and exists (
        select 1 from public.notification_mutes m
        where m.profile_id = me and m.deleted_at is null and m.scope = 'task' and m.task_id = l.task_id
      ),
      'project', project_json is not null and exists (
        select 1 from public.notification_mutes m
        where m.profile_id = me and m.deleted_at is null and m.scope = 'project' and m.project_id = l.project_id
      )
    )
  );
end;
$$;

revoke all on function public.notification_mute_link_info(text) from public, anon;
grant execute on function public.notification_mute_link_info(text) to authenticated;

-- The confirm page's button: mutes the link's task or project for the signed-in caller (its own person only, who
-- can still open it). Using a link again within its 7 days returns the same mute.
create or replace function public.use_notification_mute_link(link_token text, mute_scope text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  found_row record;
  l public.notification_mute_links;
  me uuid := auth.uid();
  target_task uuid;
  target_project uuid;
  existing uuid;
  made boolean := false;
  label text;
begin
  select * into found_row from public.notification_mute_link_row(link_token);
  if found_row.status <> 'ok' then
    return jsonb_build_object('status', found_row.status);
  end if;
  l := found_row.link;
  if mute_scope = 'task' then
    target_task := l.task_id;
    if target_task is null or not public.has_task_role(target_task, 'viewer') then
      return jsonb_build_object('status', 'no_access');
    end if;
    label := (select t.title from public.tasks t where t.id = target_task);
  elsif mute_scope = 'project' then
    target_project := l.project_id;
    if target_project is null or not public.has_project_role(target_project, 'viewer') then
      return jsonb_build_object('status', 'no_access');
    end if;
    label := (select pr.name from public.projects pr where pr.id = target_project);
  else
    raise exception 'Turn off a task or a project' using errcode = 'check_violation';
  end if;

  select m.id into existing from public.notification_mutes m
  where m.profile_id = me and m.deleted_at is null and m.scope = mute_scope
    and m.task_id is not distinct from target_task and m.project_id is not distinct from target_project;
  if existing is null then
    if (select count(*) from public.notification_mutes m where m.profile_id = me and m.deleted_at is null) >= 500 then
      raise exception 'You''ve turned off 500 tasks and projects already. Remove some in Settings → Notifications.'
        using errcode = 'check_violation';
    end if;
    begin
      insert into public.notification_mutes (profile_id, scope, task_id, project_id, source)
      values (me, mute_scope, target_task, target_project, l.channel)
      returning id into existing;
      made := true;
    exception when unique_violation then
      select m.id into existing from public.notification_mutes m
      where m.profile_id = me and m.deleted_at is null and m.scope = mute_scope
        and m.task_id is not distinct from target_task and m.project_id is not distinct from target_project;
    end;
  end if;
  update public.notification_mute_links x set last_used_at = now() where x.id = l.id;
  return jsonb_build_object('status', 'muted', 'mute_id', existing, 'scope', mute_scope, 'label', label, 'created', made);
end;
$$;

revoke all on function public.use_notification_mute_link(text, text) from public, anon;
grant execute on function public.use_notification_mute_link(text, text) to authenticated;

select public.alhc_revoke_anon_execute(array[
  'notification_kind_known(text)', 'guard_notification_preference()', 'guard_notification_mute()',
  'notification_muted(uuid, text, uuid, uuid)', 'inbox_item_muted(public.inbox_items)',
  'notification_should_send(uuid, text, uuid, uuid, text)', 'mute_notifications(text, uuid, uuid, text)',
  'unmute_notifications(uuid)', 'on_task_approver_change()',
  'create_notification_mute_link(uuid, uuid, uuid, text, text, uuid)', 'notification_mute_link_row(text)',
  'notification_mute_link_info(text)', 'use_notification_mute_link(text, text)'
]);

-- Grants last.
grant select on public.notification_preferences to authenticated;
grant insert (profile_id, kind, channel, enabled) on public.notification_preferences to authenticated;
grant update (enabled) on public.notification_preferences to authenticated;
grant select on public.notification_mutes to authenticated;
grant insert (scope, task_id, project_id, source) on public.notification_mutes to authenticated;
grant update (deleted_at) on public.notification_mutes to authenticated;
