-- Dec 3 batch 47, slice S9: task reminders (Avi's note 14). Additive only: new tables, new functions, one pg_cron
-- job, and asserted patches of existing functions. No object or row is removed and there is no tail.
--
--   1. task_reminders: several per task (at due time, 15 min, 1 hour, 1 day, 2 days before, or custom minutes).
--      They go to the task's assignee (else whoever set the reminder), and to its followers when asked. Task
--      Viewers read them; Editors set them (set_task_reminders, invoker).
--   2. A person's time zone (profile_preferences.time_zone, synced from the browser by set_my_time_zone). A
--      date-only due date reminds at 9:00 AM in the recipient's zone (person_time_zone: their zone, else their
--      digest zone, else the task's, else UTC).
--   3. The tick (alhc_reminder_tick, every 5 minutes from pg_cron) works the fire time out from the CURRENT due
--      date, so moving the due date moves the reminders; completed tasks and tasks in the Trash are skipped. Each
--      (reminder, recipient, due value) fires once (task_reminder_deliveries). Reminders are Inbox items (kind
--      'rule' with data.task_reminder, category 'reminder'), so Settings → Notifications (Reminders row), email,
--      and mutes apply through the Inbox trigger like every other notification.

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

-- 1. The new notification kind --------------------------------------------------------------------------------

create or replace function public.notification_kind_known(kind text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(kind in (
    'assigned', 'mention', 'comment', 'completed', 'approval_request', 'approval', 'message', 'status_update',
    'field_change', 'rule', 'reminder'
  ), false);
$$;

select public.alhc_patch_function(
  'public.notification_category(text, jsonb)'::regprocedure,
  $old$    else case when coalesce(item_data ->> 'field_change', '') = 'true' then 'field_change' else 'rule' end$old$,
  $new$    else case
      when coalesce(item_data ->> 'task_reminder', '') = 'true' then 'reminder'
      when coalesce(item_data ->> 'field_change', '') = 'true' then 'field_change'
      else 'rule' end$new$
);

-- Reminders' switches live in notification_preferences (notification_settings pins its kinds with a CHECK).
select public.alhc_patch_function(
  'public.set_notification_setting(text, text, boolean)'::regprocedure,
  $old$  if channel = 'slack' or category = 'approval_request' then$old$,
  $new$  if channel = 'slack' or category in ('approval_request', 'reminder') then$new$
);

-- 2. A person's time zone -----------------------------------------------------------------------------------

alter table public.profile_preferences
  add column if not exists time_zone text
    constraint profile_preferences_time_zone_check check (time_zone is null or char_length(time_zone) between 1 and 64);

comment on column public.profile_preferences.time_zone is
  'Dec 3 batch 47: the person''s IANA time zone, synced from their browser (set_my_time_zone). Date-only task '
  'reminders fire at 9:00 AM in it. Null = not known yet.';

create or replace function public.set_my_time_zone(zone text)
returns text
language plpgsql
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_allowlisted() then
    raise exception 'Sign in to change your settings' using errcode = 'insufficient_privilege';
  end if;
  if zone is null or char_length(zone) > 64
     or not exists (select 1 from pg_catalog.pg_timezone_names n where n.name = zone) then
    raise exception 'Unknown time zone' using errcode = 'check_violation';
  end if;
  insert into public.profile_preferences as p (time_zone)
  values (zone)
  on conflict (profile_id) do update set time_zone = excluded.time_zone
  where p.time_zone is distinct from excluded.time_zone;
  return zone;
end;
$$;

revoke all on function public.set_my_time_zone(text) from public, anon;
grant execute on function public.set_my_time_zone(text) to authenticated;

-- Their zone, else the zone of their digest (when set to something other than the default), else the fallback.
create or replace function public.person_time_zone(target_profile uuid, fallback text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select public.safe_timezone(coalesce(
    (select pp.time_zone from public.profile_preferences pp where pp.profile_id = target_profile),
    (select nullif(ep.time_zone, 'UTC') from public.email_preferences ep where ep.profile_id = target_profile),
    fallback,
    'UTC'
  ));
$$;

revoke all on function public.person_time_zone(uuid, text) from public, anon, authenticated;
grant execute on function public.person_time_zone(uuid, text) to service_role;

select public.alhc_patch_function(
  'public.app_shell()'::regprocedure,
  $old$'expanded_task_ids', pp.expanded_task_ids, 'my_tasks_checked', pp.my_tasks_checked, 'work_week', pp.work_week)$old$,
  $new$'expanded_task_ids', pp.expanded_task_ids, 'my_tasks_checked', pp.my_tasks_checked, 'work_week', pp.work_week,
        'time_zone', pp.time_zone)$new$
);

-- 3. Reminders ----------------------------------------------------------------------------------------------

create table public.task_reminders (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks (id),
  offset_minutes integer not null
    constraint task_reminders_offset_check check (offset_minutes between 0 and 43200),
  notify_followers boolean not null default false,
  created_by uuid default auth.uid() references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

comment on table public.task_reminders is
  'Dec 3 batch 47: a reminder offset_minutes before a task''s due time (a date-only due date counts from 9:00 AM in '
  'the recipient''s zone). To the assignee (else the reminder''s creator), plus followers when notify_followers. '
  'Removal (deleted_at) is final for the row. Fired by alhc_reminder_tick().';

create unique index task_reminders_task_offset_active_idx
  on public.task_reminders (task_id, offset_minutes) where deleted_at is null;
create index task_reminders_task_idx on public.task_reminders (task_id);
create index task_reminders_created_by_idx on public.task_reminders (created_by);

alter table public.task_reminders enable row level security;
select public.alhc_revoke_anon_grants(array['task_reminders']);
select public.alhc_revoke_client_truncate(array['task_reminders']);
revoke all on public.task_reminders from authenticated;

create trigger task_reminders_set_updated_at
  before update on public.task_reminders
  for each row execute function public.set_updated_at();

create or replace function public.task_reminder_limit()
returns integer
language sql
immutable
set search_path = ''
as $$ select 8 $$;

-- Runs as the caller: the task must be live; at most 8 live reminders a task; only notify_followers changes, or
-- the row is removed (final).
create or replace function public.guard_task_reminder()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if not exists (select 1 from public.tasks t where t.id = new.task_id and t.deleted_at is null) then
      raise exception 'Task not found' using errcode = 'no_data_found';
    end if;
    if public.is_client_role() then
      new.created_by := auth.uid();
      new.created_at := now();
      new.deleted_at := null;
    end if;
    perform pg_advisory_xact_lock(hashtextextended('task_reminders:' || new.task_id::text, 0));
    if (select count(*) from public.task_reminders r where r.task_id = new.task_id and r.deleted_at is null)
       >= public.task_reminder_limit() then
      raise exception 'A task can have at most % reminders', public.task_reminder_limit()
        using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if new.task_id is distinct from old.task_id or new.offset_minutes is distinct from old.offset_minutes
     or new.created_by is distinct from old.created_by or new.created_at is distinct from old.created_at then
    raise exception 'A reminder''s task and time can''t change; add a new one' using errcode = 'check_violation';
  end if;
  if old.deleted_at is not null and new.deleted_at is distinct from old.deleted_at then
    raise exception 'A removed reminder stays removed' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_task_reminder() from public, anon;
grant execute on function public.guard_task_reminder() to authenticated;

create trigger task_reminders_05_guard
  before insert or update on public.task_reminders
  for each row execute function public.guard_task_reminder();

create policy task_reminders_select_viewer on public.task_reminders
  for select to authenticated
  using ((exists (select 1 from public.task_projects tp_rls
      where tp_rls.task_id = task_reminders.task_id and tp_rls.deleted_at is null
        and tp_rls.project_id = any (((select public.project_ids_with_role('viewer')))::uuid[])))
    or (select public.has_task_role(task_reminders.task_id, 'viewer')));

create policy task_reminders_insert_editor on public.task_reminders
  for insert to authenticated
  with check ((exists (select 1 from public.task_projects tp_rls
      where tp_rls.task_id = task_reminders.task_id and tp_rls.deleted_at is null
        and tp_rls.project_id = any (((select public.project_ids_with_role('editor')))::uuid[])))
    or (select public.has_task_role(task_reminders.task_id, 'editor')));

create policy task_reminders_update_editor on public.task_reminders
  for update to authenticated
  using ((exists (select 1 from public.task_projects tp_rls
      where tp_rls.task_id = task_reminders.task_id and tp_rls.deleted_at is null
        and tp_rls.project_id = any (((select public.project_ids_with_role('editor')))::uuid[])))
    or (select public.has_task_role(task_reminders.task_id, 'editor')))
  with check ((exists (select 1 from public.task_projects tp_rls
      where tp_rls.task_id = task_reminders.task_id and tp_rls.deleted_at is null
        and tp_rls.project_id = any (((select public.project_ids_with_role('editor')))::uuid[])))
    or (select public.has_task_role(task_reminders.task_id, 'editor')));

-- The idempotency log: one row per (reminder, recipient, due value). No client access.
create table public.task_reminder_deliveries (
  id uuid primary key default gen_random_uuid(),
  reminder_id uuid not null references public.task_reminders (id),
  task_id uuid not null references public.tasks (id),
  recipient_id uuid not null references public.profiles (id),
  due_key text not null,
  fire_at timestamptz not null,
  outcome text not null constraint task_reminder_deliveries_outcome_check check (outcome in ('sent', 'muted')),
  created_at timestamptz not null default now(),
  constraint task_reminder_deliveries_once unique (reminder_id, recipient_id, due_key)
);

comment on table public.task_reminder_deliveries is
  'Dec 3 batch 47: which reminders went to whom for which due value (due_at, else due_on), so each fires once per '
  'due value. Written only by alhc_reminder_tick(). No client access.';

create index task_reminder_deliveries_task_idx on public.task_reminder_deliveries (task_id);
create index task_reminder_deliveries_recipient_idx on public.task_reminder_deliveries (recipient_id);

alter table public.task_reminder_deliveries enable row level security;
select public.alhc_revoke_anon_grants(array['task_reminder_deliveries']);
select public.alhc_revoke_client_truncate(array['task_reminder_deliveries']);
revoke all on public.task_reminder_deliveries from authenticated;

-- When a reminder fires: a timed due date minus the offset; a date-only one counts back from 9:00 AM in the zone
-- in local time — whole days first, then the rest on the wall clock — so "1 day before" is 9:00 AM the day
-- before even across a clock change. Mirrored by reminderFireAt() in @alhc/core/task-reminders.
create or replace function public.task_reminder_fire_at(due_on date, due_at timestamptz, offset_minutes integer, zone text)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select case
    when due_at is not null then due_at - make_interval(mins => offset_minutes)
    when due_on is not null then
      ((due_on - (offset_minutes / 1440)) + time '09:00' - make_interval(mins => offset_minutes % 1440))
        at time zone public.safe_timezone(zone)
  end;
$$;

revoke all on function public.task_reminder_fire_at(date, timestamptz, integer, text) from public, anon;
grant execute on function public.task_reminder_fire_at(date, timestamptz, integer, text) to authenticated, service_role;

-- Sets a task's whole list of reminders. Runs as the caller, so RLS and the guard decide.
-- reminders = [{ "offset_minutes": int, "notify_followers": bool }, …] (at most 8, one per offset).
create or replace function public.set_task_reminders(target_task uuid, reminders jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  item jsonb;
  mins integer;
  followers boolean;
  wanted jsonb := '{}'::jsonb;
begin
  -- One change at a time per task (review: two edits at once could each replace the other's list). The guard's
  -- insert takes the same lock again (re-entrant in this transaction).
  if target_task is not null then
    perform pg_advisory_xact_lock(hashtextextended('task_reminders:' || target_task::text, 0));
  end if;
  if auth.uid() is null then
    raise exception 'Sign in again' using errcode = 'insufficient_privilege';
  end if;
  if target_task is null or not public.has_task_role(target_task, 'viewer')
     or not exists (select 1 from public.tasks t where t.id = target_task and t.deleted_at is null) then
    raise exception 'Task not found' using errcode = 'no_data_found';
  end if;
  if not public.has_task_role(target_task, 'editor') then
    raise exception 'Only Editors and above can set reminders' using errcode = 'insufficient_privilege';
  end if;
  if reminders is null or jsonb_typeof(reminders) <> 'array' then
    raise exception 'Send a list of reminders' using errcode = 'check_violation';
  end if;
  for item in select value from jsonb_array_elements(reminders) loop
    if jsonb_typeof(item) <> 'object' or jsonb_typeof(item -> 'offset_minutes') is distinct from 'number'
       or (item -> 'offset_minutes')::numeric <> trunc((item -> 'offset_minutes')::numeric)
       or (item -> 'offset_minutes')::numeric not between 0 and 43200
       or (item ? 'notify_followers' and jsonb_typeof(item -> 'notify_followers') <> 'boolean') then
      raise exception 'Each reminder needs whole minutes before the due time (up to 30 days)'
        using errcode = 'check_violation';
    end if;
    mins := (item ->> 'offset_minutes')::integer;
    followers := coalesce((item ->> 'notify_followers')::boolean, false);
    wanted := wanted || jsonb_build_object(mins::text, followers);
  end loop;
  if (select count(*) from jsonb_object_keys(wanted)) > public.task_reminder_limit() then
    raise exception 'A task can have at most % reminders', public.task_reminder_limit()
      using errcode = 'check_violation';
  end if;

  update public.task_reminders r set deleted_at = now()
  where r.task_id = target_task and r.deleted_at is null and not (wanted ? r.offset_minutes::text);
  update public.task_reminders r set notify_followers = (wanted ->> r.offset_minutes::text)::boolean
  where r.task_id = target_task and r.deleted_at is null
    and r.notify_followers is distinct from (wanted ->> r.offset_minutes::text)::boolean;
  insert into public.task_reminders (task_id, offset_minutes, notify_followers)
  select target_task, k.key::integer, (k.value)::text::boolean
  from jsonb_each(wanted) k
  where not exists (
    select 1 from public.task_reminders r
    where r.task_id = target_task and r.deleted_at is null and r.offset_minutes = k.key::integer
  );

  return coalesce((
    select jsonb_agg(jsonb_build_object('id', r.id, 'offset_minutes', r.offset_minutes,
      'notify_followers', r.notify_followers) order by r.offset_minutes)
    from public.task_reminders r where r.task_id = target_task and r.deleted_at is null
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.set_task_reminders(uuid, jsonb) from public, anon;
grant execute on function public.set_task_reminders(uuid, jsonb) to authenticated;

-- One change to a task's reminders, applied to the list as it is under the task's lock, so two people (or two
-- tabs) adding reminders at the same moment both keep theirs. change_op: 'add' (change_offset, change_followers),
-- 'remove' (change_offset), 'followers' (change_followers, every reminder of the task). Runs as the caller;
-- set_task_reminders checks access and the list.
create or replace function public.change_task_reminder(
  target_task uuid,
  change_op text,
  change_offset integer default null,
  change_followers boolean default null
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  current_list jsonb;
  next_list jsonb;
begin
  if target_task is null then
    raise exception 'Task not found' using errcode = 'no_data_found';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('task_reminders:' || target_task::text, 0));
  select coalesce(jsonb_agg(jsonb_build_object('offset_minutes', r.offset_minutes,
           'notify_followers', r.notify_followers) order by r.offset_minutes), '[]'::jsonb)
    into current_list
  from public.task_reminders r where r.task_id = target_task and r.deleted_at is null;

  if change_op = 'add' then
    if change_offset is null or change_followers is null then
      raise exception 'Say when the reminder goes and whether followers get it' using errcode = 'check_violation';
    end if;
    if exists (select 1 from jsonb_array_elements(current_list) e where (e ->> 'offset_minutes')::integer = change_offset) then
      next_list := current_list;
    else
      next_list := current_list || jsonb_build_array(jsonb_build_object('offset_minutes', change_offset,
        'notify_followers', change_followers));
    end if;
  elsif change_op = 'remove' then
    if change_offset is null then
      raise exception 'Say which reminder to take off' using errcode = 'check_violation';
    end if;
    select coalesce(jsonb_agg(e), '[]'::jsonb) into next_list
    from jsonb_array_elements(current_list) e where (e ->> 'offset_minutes')::integer <> change_offset;
  elsif change_op = 'followers' then
    if change_followers is null then
      raise exception 'Say whether followers get the reminders' using errcode = 'check_violation';
    end if;
    select coalesce(jsonb_agg(jsonb_set(e, '{notify_followers}', to_jsonb(change_followers))), '[]'::jsonb)
      into next_list
    from jsonb_array_elements(current_list) e;
  else
    raise exception 'Unknown reminder change' using errcode = 'check_violation';
  end if;

  return public.set_task_reminders(target_task, next_list);
end;
$$;

revoke all on function public.change_task_reminder(uuid, text, integer, boolean) from public, anon;
grant execute on function public.change_task_reminder(uuid, text, integer, boolean) to authenticated;

-- 4. The tick -----------------------------------------------------------------------------------------------

-- Every 5 minutes from pg_cron. A reminder fires when its moment (from the task's CURRENT due date) has passed
-- within the last hour (missed ticks catch up), never for a moment before the reminder was set, once per
-- (reminder, recipient, due value). Completed tasks and tasks in the Trash are skipped. Delivery is an Inbox
-- item through notify_with (the recipient must still be able to open the task), so the Inbox / email switches
-- and mutes apply in the Inbox trigger; a muted recipient is logged as 'muted'.
create or replace function public.alhc_reminder_tick(at timestamptz default now())
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  rec record;
  zone text;
  fire timestamptz;
  key text;
  logged uuid;
  muted boolean;
  sent integer := 0;
  saved_sub text := current_setting('request.jwt.claim.sub', true);
begin
  perform pg_advisory_xact_lock(hashtextextended('alhc_reminder_tick', 0));
  -- Nobody is the actor of a reminder.
  perform set_config('request.jwt.claim.sub', '', true);
  for rec in
    select r.id as reminder_id, r.offset_minutes, r.created_at as reminder_created, t.id as task_id,
           t.due_on, t.due_at, t.time_zone, p.profile_id
    from public.task_reminders r
    join public.tasks t on t.id = r.task_id
    cross join lateral (
      select coalesce(t.assignee_id, r.created_by) as profile_id
      union
      select f.profile_id from public.task_followers f
      where r.notify_followers and f.task_id = t.id and f.deleted_at is null
    ) p
    where r.deleted_at is null
      and t.deleted_at is null
      and t.completed_at is null
      and t.due_on is not null
      and t.due_on between (at - interval '2 days')::date and (at + interval '32 days')::date
      and p.profile_id is not null
  loop
    zone := public.person_time_zone(rec.profile_id, rec.time_zone);
    fire := public.task_reminder_fire_at(rec.due_on, rec.due_at, rec.offset_minutes, zone);
    continue when fire is null or fire > at or fire <= at - interval '1 hour' or fire < rec.reminder_created;
    key := coalesce(rec.due_at::text, rec.due_on::text);
    muted := public.notification_muted(rec.profile_id, 'reminder', rec.task_id, null);
    logged := null;
    insert into public.task_reminder_deliveries (reminder_id, task_id, recipient_id, due_key, fire_at, outcome)
    values (rec.reminder_id, rec.task_id, rec.profile_id, key, fire, case when muted then 'muted' else 'sent' end)
    on conflict on constraint task_reminder_deliveries_once do nothing
    returning id into logged;
    continue when logged is null or muted;
    perform public.notify_with(rec.profile_id, rec.task_id, 'rule', null, jsonb_build_object(
      'task_reminder', true,
      'reminder_id', rec.reminder_id,
      'offset_minutes', rec.offset_minutes,
      'due_on', rec.due_on,
      'due_at', rec.due_at,
      'time_zone', zone,
      'message', case
        when rec.due_at is not null
          then 'Due ' || to_char(rec.due_at at time zone zone, 'Dy, Mon FMDD "at" FMHH12:MI AM')
        else 'Due ' || to_char(rec.due_on, 'Dy, Mon FMDD')
      end
    ));
    sent := sent + 1;
  end loop;
  perform set_config('request.jwt.claim.sub', coalesce(saved_sub, ''), true);
  return sent;
end;
$$;

revoke all on function public.alhc_reminder_tick(timestamptz) from public, anon, authenticated;
grant execute on function public.alhc_reminder_tick(timestamptz) to service_role;

do $$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    perform cron.schedule('alhc-task-reminders', '*/5 * * * *', 'select public.alhc_reminder_tick()');
  end if;
end $$;

-- 5. The task pane and repeating tasks ------------------------------------------------------------------------

select public.alhc_patch_function(
  'public.task_pane_rows(uuid, integer, integer)'::regprocedure,
  $old$    'email_activity', coalesce((
      select jsonb_agg(to_jsonb(ea) order by ea.created_at)$old$,
  $new$    'reminders', coalesce((
      select jsonb_agg(jsonb_build_object('id', tr.id, 'offset_minutes', tr.offset_minutes,
        'notify_followers', tr.notify_followers) order by tr.offset_minutes)
      from public.task_reminders tr
      where tr.task_id = target_task and tr.deleted_at is null
    ), '[]'::jsonb),
    'email_activity', coalesce((
      select jsonb_agg(to_jsonb(ea) order by ea.created_at)$new$
);

-- A repeating task's next occurrence keeps its reminders.
select public.alhc_patch_function(
  'public.spawn_next_occurrence()'::regprocedure,
  $old$  perform public.copy_task_tags(new.id, next_id);$old$,
  $new$  perform public.copy_task_tags(new.id, next_id);
  insert into public.task_reminders (task_id, offset_minutes, notify_followers, created_by)
  select next_id, x.offset_minutes, x.notify_followers, x.created_by
  from public.task_reminders x where x.task_id = new.id and x.deleted_at is null;$new$
);

select public.alhc_revoke_anon_execute(array[
  'notification_kind_known(text)', 'set_my_time_zone(text)', 'person_time_zone(uuid, text)',
  'task_reminder_limit()', 'guard_task_reminder()', 'task_reminder_fire_at(date, timestamptz, integer, text)',
  'set_task_reminders(uuid, jsonb)', 'change_task_reminder(uuid, text, integer, boolean)',
  'alhc_reminder_tick(timestamptz)'
]);

-- Grants last.
grant insert (time_zone), update (time_zone) on public.profile_preferences to authenticated;
grant select on public.task_reminders to authenticated;
grant insert (task_id, offset_minutes, notify_followers) on public.task_reminders to authenticated;
grant update (notify_followers, deleted_at) on public.task_reminders to authenticated;
