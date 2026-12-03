-- Dec 3 batch 47, slice S9 (20261203100000_dec3_b47_reminders_a.sql): task reminders.
--   a3100680…01 b47r-owner@example.com     Ro Owner     (owns P)
--   a3100680…02 b47r-editor@example.com    Re Editor    (Editor of P; the assignee; New York)
--   a3100680…03 b47r-viewer@example.com    Rv Viewer    (Viewer of P)
--   a3100680…04 b47r-follower@example.com  Rf Follower  (Editor of P; follows; Jerusalem)
--   a3100680…05 b47r-outsider@example.com  Ro Outsider  (no project)

\set ON_ERROR_STOP 1

create temporary table b47r_ids (name text primary key, id uuid) on commit preserve rows;
grant all on b47r_ids to authenticated, anon, service_role;

insert into public.allowed_emails (email, note) values
  ('b47r-owner@example.com', 'batch 47'), ('b47r-editor@example.com', 'batch 47'),
  ('b47r-viewer@example.com', 'batch 47'), ('b47r-follower@example.com', 'batch 47'),
  ('b47r-outsider@example.com', 'batch 47');
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('a3100680-0000-4000-8000-000000000001', 'b47r-owner@example.com', now(), '{"full_name":"Ro Owner"}'),
  ('a3100680-0000-4000-8000-000000000002', 'b47r-editor@example.com', now(), '{"full_name":"Re Editor"}'),
  ('a3100680-0000-4000-8000-000000000003', 'b47r-viewer@example.com', now(), '{"full_name":"Rv Viewer"}'),
  ('a3100680-0000-4000-8000-000000000004', 'b47r-follower@example.com', now(), '{"full_name":"Rf Follower"}'),
  ('a3100680-0000-4000-8000-000000000005', 'b47r-outsider@example.com', now(), '{"full_name":"Ro Outsider"}');

-- 0. Shape, grants, the kind, the schedule, and the fire-time math.
do $$
begin
  assert not has_table_privilege('anon', 'public.task_reminders', 'select'), 'nothing for anon';
  assert not has_table_privilege('authenticated', 'public.task_reminder_deliveries', 'select'), 'log: no client access';
  assert not has_table_privilege('authenticated', 'public.task_reminders', 'truncate'), 'no truncate';
  assert not has_column_privilege('authenticated', 'public.task_reminders', 'offset_minutes', 'update'), 'time fixed';
  assert has_function_privilege('authenticated', 'public.set_task_reminders(uuid,jsonb)', 'execute'), 'client call';
  assert not (select prosecdef from pg_proc where oid = 'public.set_task_reminders(uuid,jsonb)'::regprocedure), 'invoker';
  assert not (select prosecdef from pg_proc where oid = 'public.set_my_time_zone(text)'::regprocedure), 'invoker';
  assert not has_function_privilege('authenticated', 'public.alhc_reminder_tick(timestamptz)', 'execute'), 'tick: not clients';
  assert not has_function_privilege('anon', 'public.alhc_reminder_tick(timestamptz)', 'execute'), 'tick: not anon';
  assert has_function_privilege('service_role', 'public.alhc_reminder_tick(timestamptz)', 'execute'), 'tick: service';
  assert not has_function_privilege('authenticated', 'public.person_time_zone(uuid,text)', 'execute'), 'internal';
  assert exists (select 1 from cron.job where jobname = 'alhc-task-reminders' and schedule = '*/5 * * * *'),
    'scheduled every 5 minutes';

  assert public.notification_kind_known('reminder') and public.notification_kind_known('approval_request'), 'kinds';
  assert public.notification_category('rule', '{"task_reminder": true}') = 'reminder', 'reminder category';
  assert public.notification_category('rule', '{"field_change": true}') = 'field_change', 'field changes unchanged';
  assert public.notification_category('rule', '{}') = 'rule', 'rules unchanged';

  -- Timed: the due time minus the offset.
  assert public.task_reminder_fire_at(null, '2026-12-10 20:00+00', 60, 'Asia/Jerusalem') = '2026-12-10 19:00+00', 'timed';
  assert public.task_reminder_fire_at('2026-12-10', '2026-12-10 20:00+00', 0, 'UTC') = '2026-12-10 20:00+00', 'at due time';
  -- Date-only: 9:00 AM in the recipient's zone.
  assert public.task_reminder_fire_at('2026-12-10', null, 0, 'Asia/Jerusalem') = '2026-12-10 07:00+00', 'date-only Jerusalem';
  assert public.task_reminder_fire_at('2026-12-10', null, 1440, 'Asia/Jerusalem') = '2026-12-09 07:00+00', 'a day before';
  assert public.task_reminder_fire_at('2026-12-10', null, 15, 'America/New_York') = '2026-12-10 13:45+00', 'New York';
  assert public.task_reminder_fire_at('2026-12-10', null, 0, 'Not/AZone') = '2026-12-10 09:00+00', 'bad zone = UTC';
  -- Review F11: across a clock change a date-only reminder still fires at 9:00 local (New York, Mar 8 2026 springs
  -- forward; Nov 1 2026 falls back).
  assert public.task_reminder_fire_at('2026-03-09', null, 1440, 'America/New_York') = '2026-03-08 13:00+00', 'spring forward: 9:00 EDT';
  assert public.task_reminder_fire_at('2026-03-09', null, 2880, 'America/New_York') = '2026-03-07 14:00+00', '2 days: 9:00 EST';
  assert public.task_reminder_fire_at('2026-11-02', null, 1440, 'America/New_York') = '2026-11-01 14:00+00', 'fall back: 9:00 EST';
  assert public.task_reminder_fire_at('2026-03-09', null, 1500, 'America/New_York') = '2026-03-08 12:00+00', '1 day 1 hour: 8:00 EDT';
  assert public.task_reminder_fire_at(null, null, 0, 'UTC') is null, 'no due date';
end $$;

-- Project and tasks.
set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100680-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  p uuid; s uuid; label text;
begin
  insert into public.projects (workspace_id, name) values ('00000000-0000-4000-8000-000000000001', 'B47R P') returning id into p;
  insert into public.sections (project_id, name) values (p, 'Doing') returning id into s;
  perform public.add_project_member(p, 'b47r-editor@example.com', 'editor');
  perform public.add_project_member(p, 'b47r-viewer@example.com', 'viewer');
  perform public.add_project_member(p, 'b47r-follower@example.com', 'editor');
  insert into b47r_ids values ('p', p), ('s', s);
  foreach label in array array['timed', 'dateonly', 'done', 'trash', 'muted', 'none'] loop
    insert into b47r_ids values (label, public.create_task(p, s, 'B47R ' || label));
  end loop;
  update public.tasks set assignee_id = 'a3100680-0000-4000-8000-000000000002'
  where id in (select id from b47r_ids where name in ('timed', 'dateonly', 'done', 'trash', 'muted'));
  update public.tasks set due_at = date_trunc('hour', now()) + interval '3 days', time_zone = 'UTC'
  where id in (select id from b47r_ids where name in ('timed', 'done', 'trash', 'muted'));
  update public.tasks set due_on = current_date + 5 where id = (select id from b47r_ids where name = 'dateonly');
  insert into public.task_followers (task_id, profile_id)
  values ((select id from b47r_ids where name = 'timed'), 'a3100680-0000-4000-8000-000000000004');
end $$;

-- 1. Time zones.
select set_config('request.jwt.claim.sub', 'a3100680-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
begin
  assert public.set_my_time_zone('America/New_York') = 'America/New_York', 'saved';
  begin
    perform public.set_my_time_zone('Not/AZone');
    assert false, 'unknown zone refused';
  exception when check_violation then null;
  end;
  assert (public.app_shell() -> 'preferences' ->> 'time_zone') = 'America/New_York', 'app_shell carries the zone';
end $$;
select set_config('request.jwt.claim.sub', 'a3100680-0000-4000-8000-000000000004', false) is not null as ok \gset
select public.set_my_time_zone('Asia/Jerusalem') is not null as ok \gset

reset role;
do $$
begin
  assert public.person_time_zone('a3100680-0000-4000-8000-000000000002', 'UTC') = 'America/New_York', 'own zone first';
  assert public.person_time_zone('a3100680-0000-4000-8000-000000000003', 'Europe/Paris') = 'Europe/Paris', 'then the fallback';
  assert public.person_time_zone('a3100680-0000-4000-8000-000000000003', null) = 'UTC', 'then UTC';
end $$;

-- 2. Setting reminders.
set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100680-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
declare
  timed uuid := (select id from b47r_ids where name = 'timed');
  res jsonb;
begin
  res := public.set_task_reminders(timed, '[{"offset_minutes":0},{"offset_minutes":60},{"offset_minutes":1440}]');
  assert jsonb_array_length(res) = 3, 'three reminders';
  res := public.set_task_reminders(timed, '[{"offset_minutes":60,"notify_followers":true}]');
  assert jsonb_array_length(res) = 1 and (res -> 0 ->> 'notify_followers')::boolean, 'kept one, followers on';
  assert (select count(*) from public.task_reminders where task_id = timed) = 3, 'others removed softly';
  assert (select count(*) from public.task_reminders where task_id = timed and deleted_at is null) = 1, 'one live';
  begin
    perform public.set_task_reminders(timed, (select jsonb_agg(jsonb_build_object('offset_minutes', g)) from generate_series(1, 9) g));
    assert false, 'at most 8';
  exception when check_violation then null;
  end;
  begin
    perform public.set_task_reminders(timed, '[{"offset_minutes":50000}]');
    assert false, 'at most 30 days';
  exception when check_violation then null;
  end;
  begin
    perform public.set_task_reminders(timed, '[{"offset_minutes":1.5}]');
    assert false, 'whole minutes';
  exception when check_violation then null;
  end;
  begin
    update public.task_reminders set deleted_at = null where task_id = timed and deleted_at is not null;
    assert false, 'a removed reminder stays removed';
  exception when check_violation then null;
  end;
  perform public.set_task_reminders((select id from b47r_ids where name = 'dateonly'), '[{"offset_minutes":1440}]');
  perform public.set_task_reminders((select id from b47r_ids where name = 'done'), '[{"offset_minutes":60}]');
  perform public.set_task_reminders((select id from b47r_ids where name = 'trash'), '[{"offset_minutes":60}]');
  perform public.set_task_reminders((select id from b47r_ids where name = 'muted'), '[{"offset_minutes":60}]');
  assert (public.task_pane_rows(timed, 20, 20) -> 'reminders' -> 0 ->> 'offset_minutes')::int = 60, 'pane data';
  assert public.task_pane_rows((select id from b47r_ids where name = 'none'), 20, 20) -> 'reminders' = '[]'::jsonb,
    'empty list';
  -- Mute one task (the Inbox trigger's mute check covers reminders).
  perform public.mute_notifications('task', (select id from b47r_ids where name = 'muted'), null, 'settings');
  -- Reminder switches live in notification_preferences.
  perform public.set_notification_setting('reminder', 'email', true);
  assert (select enabled from public.notification_preferences where kind = 'reminder' and channel = 'email'), 'stored';
end $$;

select set_config('request.jwt.claim.sub', 'a3100680-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
begin
  assert (select count(*) from public.task_reminders where task_id = (select id from b47r_ids where name = 'timed')
    and deleted_at is null) = 1, 'Viewers read reminders';
  begin
    perform public.set_task_reminders((select id from b47r_ids where name = 'timed'), '[]');
    assert false, 'Viewers can''t set them';
  exception when insufficient_privilege then null;
  end;
end $$;
select set_config('request.jwt.claim.sub', 'a3100680-0000-4000-8000-000000000005', false) is not null as ok \gset
do $$
begin
  perform public.set_task_reminders((select id from b47r_ids where name = 'timed'), '[]');
  assert false, 'outsiders get not found';
exception when no_data_found then null;
end $$;

-- 2b. Review: one change at a time per task. set_task_reminders takes the task's lock first (before it removes
-- anything), and change_task_reminder applies one change under that lock, so two tabs adding at once both keep
-- theirs (the second waits for the first, then reads the list with the first's reminder in it).
select set_config('request.jwt.claim.sub', 'a3100680-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
declare
  t uuid := (select id from b47r_ids where name = 'none');
  k bigint := hashtextextended('task_reminders:' || (select id from b47r_ids where name = 'none')::text, 0);
  res jsonb;
begin
  assert not exists (select 1 from pg_locks l where l.locktype = 'advisory' and l.pid = pg_backend_pid()
    and l.objsubid = 1 and l.classid::text::bigint = ((k >> 32) & 4294967295) and l.objid::text::bigint = (k & 4294967295)),
    'no lock yet';
  -- An empty list inserts nothing, so only the lock at the start can hold the task.
  perform public.set_task_reminders(t, '[]');
  assert exists (select 1 from pg_locks l where l.locktype = 'advisory' and l.pid = pg_backend_pid()
    and l.objsubid = 1 and l.classid::text::bigint = ((k >> 32) & 4294967295) and l.objid::text::bigint = (k & 4294967295)),
    'set_task_reminders takes the task''s lock before it changes anything';
end $$;
do $$
declare
  t uuid := (select id from b47r_ids where name = 'none');
  k bigint := hashtextextended('task_reminders:' || (select id from b47r_ids where name = 'none')::text, 0);
  res jsonb;
begin
  -- Tab A and tab B each add one, neither sending the other's: both stay.
  res := public.change_task_reminder(t, 'add', 60, false);
  assert exists (select 1 from pg_locks l where l.locktype = 'advisory' and l.pid = pg_backend_pid()
    and l.objsubid = 1 and l.classid::text::bigint = ((k >> 32) & 4294967295) and l.objid::text::bigint = (k & 4294967295)),
    'change_task_reminder holds the task''s lock';
  res := public.change_task_reminder(t, 'add', 1440, true);
  assert jsonb_array_length(res) = 2, 'both adds survive';
  assert (select array_agg(offset_minutes order by offset_minutes) from public.task_reminders
    where task_id = t and deleted_at is null) = array[60, 1440], 'both rows live';
  res := public.change_task_reminder(t, 'add', 60, true);
  assert jsonb_array_length(res) = 2 and not (res -> 0 ->> 'notify_followers')::boolean, 'adding twice changes nothing';
  res := public.change_task_reminder(t, 'followers', null, true);
  assert (select bool_and((e ->> 'notify_followers')::boolean) from jsonb_array_elements(res) e), 'followers for all';
  res := public.change_task_reminder(t, 'remove', 60);
  assert jsonb_array_length(res) = 1 and (res -> 0 ->> 'offset_minutes')::int = 1440, 'remove takes only that one';
  res := public.change_task_reminder(t, 'remove', 5);
  assert jsonb_array_length(res) = 1, 'removing one that isn''t there changes nothing';
  begin
    perform public.change_task_reminder(t, 'add', 50000, false);
    assert false, 'at most 30 days';
  exception when check_violation then null;
  end;
  begin
    perform public.change_task_reminder(t, 'replace', 60, false);
    assert false, 'unknown change';
  exception when check_violation then null;
  end;
  begin
    perform public.change_task_reminder(t, 'add', 60, null);
    assert false, 'add needs the followers choice';
  exception when check_violation then null;
  end;
  perform public.set_task_reminders(t, '[]');
end $$;
do $$
begin
  assert not (select prosecdef from pg_proc where oid = 'public.change_task_reminder(uuid,text,integer,boolean)'::regprocedure),
    'invoker';
  assert not has_function_privilege('anon', 'public.change_task_reminder(uuid,text,integer,boolean)', 'execute'), 'not anon';
end $$;
select set_config('request.jwt.claim.sub', 'a3100680-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
begin
  perform public.change_task_reminder((select id from b47r_ids where name = 'timed'), 'add', 30, false);
  assert false, 'Viewers can''t change them';
exception when insufficient_privilege then null;
end $$;
select set_config('request.jwt.claim.sub', 'a3100680-0000-4000-8000-000000000005', false) is not null as ok \gset
do $$
begin
  perform public.change_task_reminder((select id from b47r_ids where name = 'timed'), 'remove', 60);
  assert false, 'outsiders get not found';
exception when no_data_found then null;
end $$;

-- Complete one task and trash another (as the Owner).
select set_config('request.jwt.claim.sub', 'a3100680-0000-4000-8000-000000000001', false) is not null as ok \gset
update public.tasks set completed_at = now() where id = (select id from b47r_ids where name = 'done');
select public.trash_task((select id from b47r_ids where name = 'trash')) is not null as ok \gset

-- 3. The tick.
reset role;
select set_config('request.jwt.claim.sub', '', false) is not null as ok \gset
do $$
declare
  timed uuid := (select id from b47r_ids where name = 'timed');
  due timestamptz := (select due_at from public.tasks where id = timed);
  editor uuid := 'a3100680-0000-4000-8000-000000000002';
  follower uuid := 'a3100680-0000-4000-8000-000000000004';
  n integer;
  item public.inbox_items;
begin
  -- Before its moment: nothing.
  assert public.alhc_reminder_tick(due - interval '61 minutes') = 0, 'not yet';
  -- At its moment: the assignee and the follower (and the Owner, who follows the task they made).
  n := public.alhc_reminder_tick(due - interval '59 minutes');
  assert (select count(*) from public.inbox_items where task_id = timed and data ->> 'task_reminder' = 'true'
    and recipient_id = editor) = 1, 'assignee reminded';
  assert (select count(*) from public.inbox_items where task_id = timed and data ->> 'task_reminder' = 'true'
    and recipient_id = follower) = 1, 'follower reminded';
  select * into item from public.inbox_items where task_id = timed and recipient_id = editor
    and data ->> 'task_reminder' = 'true';
  assert item.kind = 'rule' and item.actor_id is null, 'an Inbox item with no actor';
  assert public.notification_category(item.kind, item.data) = 'reminder', 'category reminder';
  assert item.data ->> 'time_zone' = 'America/New_York' and item.data ->> 'message' like 'Due %', 'carries when';
  assert exists (select 1 from public.email_outbox where to_profile_id = editor
    and payload ->> 'category' = 'reminder'), 'the reminder email the editor asked for';
  -- Once per due value.
  assert public.alhc_reminder_tick(due - interval '58 minutes') = 0, 'not twice';
  assert public.alhc_reminder_tick(due - interval '30 minutes') = 0, 'not twice later either';
  -- Completed and trashed tasks: nothing. Muted: logged, no item.
  assert not exists (select 1 from public.inbox_items where data ->> 'task_reminder' = 'true'
    and task_id in (select id from b47r_ids where name in ('done', 'trash', 'muted'))), 'done / trash / muted: no item';
  assert (select outcome from public.task_reminder_deliveries
    where task_id = (select id from b47r_ids where name = 'muted')) = 'muted', 'muted logged';
  assert not exists (select 1 from public.task_reminder_deliveries
    where task_id in (select id from b47r_ids where name in ('done', 'trash'))), 'done / trash: nothing logged';
  -- Too late (more than an hour past): nothing.
  update public.tasks set due_at = due + interval '1 day' where id = timed;
  assert public.alhc_reminder_tick(due + interval '1 day' + interval '2 hours') = 0, 'missed by over an hour';
  -- Moving the due date moves the reminder; it fires again for the new date.
  update public.tasks set due_at = due + interval '2 days' where id = timed;
  assert public.alhc_reminder_tick(due + interval '2 days' - interval '70 minutes') = 0, 'moved: not yet';
  perform public.alhc_reminder_tick(due + interval '2 days' - interval '55 minutes');
  assert (select count(*) from public.inbox_items where task_id = timed and data ->> 'task_reminder' = 'true'
    and recipient_id = editor) = 2, 'moved: reminded again';

  -- Date-only, a day before, 9:00 AM New York for the assignee.
  declare
    d uuid := (select id from b47r_ids where name = 'dateonly');
    fire timestamptz := ((current_date + 4) + time '09:00') at time zone 'America/New_York';
  begin
    perform public.alhc_reminder_tick(fire - interval '1 minute');
    assert not exists (select 1 from public.inbox_items where task_id = d and data ->> 'task_reminder' = 'true'),
      'date-only: not before 9:00';
    perform public.alhc_reminder_tick(fire + interval '1 minute');
    assert (select count(*) from public.inbox_items where task_id = d and recipient_id = editor
      and data ->> 'task_reminder' = 'true') = 1, 'date-only: at 9:00 in their zone';
  end;
end $$;

-- A reminder added after its moment never fires; a repeating task's next occurrence keeps its reminders.
set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100680-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
declare
  t uuid := (select id from b47r_ids where name = 'none');
begin
  update public.tasks set due_at = now() + interval '10 minutes', time_zone = 'UTC',
    assignee_id = 'a3100680-0000-4000-8000-000000000002',
    recurrence = '{"freq":"daily","interval":1,"ends":{"type":"never"},"timezone":"UTC"}'
  where id = t;
  perform public.set_task_reminders(t, '[{"offset_minutes":60}]');
end $$;
reset role;
select set_config('request.jwt.claim.sub', '', false) is not null as ok \gset
do $$
declare
  t uuid := (select id from b47r_ids where name = 'none');
  nxt uuid;
begin
  perform public.alhc_reminder_tick(now() + interval '1 minute');
  assert not exists (select 1 from public.inbox_items where task_id = t and data ->> 'task_reminder' = 'true'),
    'set after its moment: never fires';
  update public.tasks set completed_at = now() where id = t;
  select recurrence_next_id into nxt from public.tasks where id = t;
  assert nxt is not null, 'next occurrence spawned';
  assert exists (select 1 from public.task_reminders where task_id = nxt and offset_minutes = 60 and deleted_at is null),
    'next occurrence keeps its reminders';
end $$;
