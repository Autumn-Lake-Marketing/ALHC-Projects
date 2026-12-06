-- Dec 3 batch 47, slack channels (20261203090000_dec3_b47_slack_channels_a.sql, Avi's note 16 outbound):
-- a project's own Slack channel, the project activity that posts there, and one thread per task.
--   project_slack_channels / slack_task_threads have no client access; project_slack_channel (Viewers+),
--   set_project_slack_channel / clear_project_slack_channel (the project's Owners); activity triggers on
--   task_stories (deferred), comments, approval_rounds → queue_project_slack_activity → integration_outbox
--   (one row per distinct channel, slack_thread_key for threads); claim serializes a thread and adds its ts;
--   complete records the first post's ts; failed channel posts write no task story; the delivery log names
--   them "Project channel".
--   a31b4709…01 b47c-owner@example.com   Odette Owner (workspace admin; owns P, Q, R)
--   a31b4709…02 b47c-editor@example.com  Ed Editor (Editor of P)
--   a31b4709…03 b47c-viewer@example.com  Val Viewer (Viewer of P)
--   a31b4709…04 b47c-other@example.com   Oz Other (in nothing)

\set ON_ERROR_STOP 1

create temporary table b47c_ids (name text primary key, id uuid) on commit preserve rows;
grant all on b47c_ids to authenticated, anon, service_role;

insert into public.allowed_emails (email, note) values
  ('b47c-owner@example.com', 'batch 47 slack channels'),
  ('b47c-editor@example.com', 'batch 47 slack channels'),
  ('b47c-viewer@example.com', 'batch 47 slack channels'),
  ('b47c-other@example.com', 'batch 47 slack channels');
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('a31b4709-0000-4000-8000-000000000001', 'b47c-owner@example.com', now(), '{"full_name":"Odette Owner"}'),
  ('a31b4709-0000-4000-8000-000000000002', 'b47c-editor@example.com', now(), '{"full_name":"Ed Editor"}'),
  ('a31b4709-0000-4000-8000-000000000003', 'b47c-viewer@example.com', now(), '{"full_name":"Val Viewer"}'),
  ('a31b4709-0000-4000-8000-000000000004', 'b47c-other@example.com', now(), '{"full_name":"Oz Other"}');
select public.seed_workspace_admin('b47c-owner@example.com');

-- ---------------------------------------------------------------------------------------------
-- Shape
-- ---------------------------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array['project_slack_channels', 'slack_task_threads'] loop
    assert (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass), t || ': RLS on';
    assert not has_table_privilege('anon', 'public.' || t, 'select'), t || ': nothing for anon';
    assert not has_table_privilege('authenticated', 'public.' || t, 'select')
      and not has_table_privilege('authenticated', 'public.' || t, 'insert')
      and not has_table_privilege('authenticated', 'public.' || t, 'update')
      and not has_table_privilege('authenticated', 'public.' || t, 'truncate'), t || ': no client access at all';
  end loop;
  foreach t in array array['project_slack_channel(uuid)', 'set_project_slack_channel(uuid, jsonb, text[], boolean)',
                           'clear_project_slack_channel(uuid)'] loop
    assert (select prosecdef from pg_proc where oid = ('public.' || t)::regprocedure), t || ' is a definer';
    assert has_function_privilege('authenticated', 'public.' || t, 'execute'), t || ': signed-in people call it';
    assert not has_function_privilege('anon', 'public.' || t, 'execute'), t || ': not anon';
  end loop;
  assert not (select prosecdef from pg_proc where oid = 'public.can_manage_project_slack(uuid)'::regprocedure)
    and has_function_privilege('authenticated', 'public.can_manage_project_slack(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.can_manage_project_slack(uuid)', 'execute'), 'can_manage_project_slack: invoker';
  foreach t in array array['queue_project_slack_activity(uuid, text, uuid, jsonb)',
                           'slack_activity_line(uuid, uuid, text, uuid, jsonb, uuid)',
                           'slack_activity_payload(uuid, uuid, text, uuid, jsonb, uuid, boolean)',
                           'on_task_story_slack()', 'on_comment_slack()', 'on_approval_round_slack()'] loop
    assert not has_function_privilege('authenticated', 'public.' || t, 'execute')
      and not has_function_privilege('anon', 'public.' || t, 'execute'), t || ' is internal';
  end loop;
  assert (select tgdeferrable and tginitdeferred from pg_trigger
          where tgname = 'task_stories_zz_slack_activity' and tgrelid = 'public.task_stories'::regclass),
    'story posts wait for the commit';
  assert (select count(*) from pg_trigger where tgdeferrable and tginitdeferred and tgname in
          ('comments_after_insert_zzz_slack', 'approval_rounds_zz_slack_sent', 'approval_rounds_zz_slack_decided')) = 3,
    'so do comment and approval posts (one transaction''s posts keep their order)';
  assert not has_column_privilege('authenticated', 'public.integration_outbox', 'slack_thread_key', 'select'),
    'the outbox stays out of reach';
end $$;

-- ---------------------------------------------------------------------------------------------
-- Setup: Slack connected; P, Q, R
-- ---------------------------------------------------------------------------------------------

set role authenticated;
select set_config('request.jwt.claim.sub', 'a31b4709-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  p uuid;
  q uuid;
  r uuid;
  n uuid;
  s uuid;
begin
  perform public.manage_slack_workspace('connect', jsonb_build_object(
    'token', 'xoxb-4747-4747-abcdefghijklmnop', 'team_id', 'T0B47TEAM', 'team_name', 'Autumn Lake',
    'channels', jsonb_build_array(jsonb_build_object('id', 'C0B47AAAA', 'name', 'design'))));
  insert into public.projects (workspace_id, name) values ('00000000-0000-4000-8000-000000000001', 'B47C P') returning id into p;
  insert into public.projects (workspace_id, name) values ('00000000-0000-4000-8000-000000000001', 'B47C Q') returning id into q;
  insert into public.projects (workspace_id, name) values ('00000000-0000-4000-8000-000000000001', 'B47C R') returning id into r;
  insert into public.projects (workspace_id, name) values ('00000000-0000-4000-8000-000000000001', 'B47C None') returning id into n;
  perform public.add_project_member(p, 'b47c-editor@example.com', 'editor');
  perform public.add_project_member(p, 'b47c-viewer@example.com', 'viewer');
  insert into public.sections (project_id, name, sort_order) values (p, 'Intake', 1024) returning id into s;
  insert into b47c_ids values ('p', p), ('q', q), ('r', r), ('n', n), ('s', s);
end $$;

-- Below Owner: no connecting; non-members read nothing.
select set_config('request.jwt.claim.sub', 'a31b4709-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
begin
  assert not public.can_manage_project_slack((select id from b47c_ids where name = 'p')), 'an Editor can''t manage it';
  perform public.set_project_slack_channel((select id from b47c_ids where name = 'p'),
    '{"id": "C0B47AAAA", "name": "design"}'::jsonb, null, null);
  raise exception 'an Editor should not connect a channel';
exception when insufficient_privilege then null;
end $$;

select set_config('request.jwt.claim.sub', 'a31b4709-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  p uuid := (select id from b47c_ids where name = 'p');
  q uuid := (select id from b47c_ids where name = 'q');
  r uuid := (select id from b47c_ids where name = 'r');
  dest uuid;
  result jsonb;
begin
  assert public.can_manage_project_slack(p), 'the Owner manages it';
  assert public.project_slack_channel(p) is null, 'nothing connected yet';
  begin
    perform public.set_project_slack_channel(p, null, array['completed'], null);
    raise exception 'changing events needs a channel first';
  exception when no_data_found then null;
  end;
  begin
    perform public.set_project_slack_channel(p, '{"id": "not a channel", "name": "x"}'::jsonb, null, null);
    raise exception 'a bad channel id should fail';
  exception when check_violation then null;
  end;
  select (d ->> 'id')::uuid into dest from jsonb_array_elements(public.slack_settings() -> 'destinations') d
  where d ->> 'name' = 'design';
  result := public.set_project_slack_channel(p, jsonb_build_object('destination_id', dest), null, null);
  assert result -> 'channel' ->> 'id' = 'C0B47AAAA' and result -> 'channel' ->> 'name' = 'design', format('P → #design, got %s', result);
  assert jsonb_array_length(result -> 'events') = 7 and (result ->> 'threaded')::boolean and (result ->> 'connected')::boolean,
    'every kind on, threaded, by default';
  assert result::text not like '%xoxb%', 'never the token';
  -- Q links the same channel: the existing destination is reused.
  result := public.set_project_slack_channel(q, jsonb_build_object('destination_id', dest), null, null);
  assert (result -> 'channel' ->> 'destination_id')::uuid = dest, 'one destination per channel';
  -- F15: an Owner can't rename, re-flag as private, or invent a workspace destination with typed channel data.
  begin
    perform public.set_project_slack_channel(q, '{"id": "C0B47AAAA", "name": "leadership-private", "is_private": true}'::jsonb, null, null);
    raise exception 'typed channel data must not reach the shared destinations';
  exception when check_violation then null;
  end;
  begin
    perform public.set_project_slack_channel(q, '{"id": "C0B47ZZZZ", "name": "made-up"}'::jsonb, null, null);
    raise exception 'a channel nobody verified must not be listed';
  exception when check_violation then null;
  end;
  assert exists (select 1 from jsonb_array_elements(public.slack_settings() -> 'destinations') d
                 where (d ->> 'id')::uuid = dest and d ->> 'name' = 'design' and not coalesce((d ->> 'is_private')::boolean, false)),
    'the shared destination keeps its name and privacy';
  assert not exists (select 1 from jsonb_array_elements(public.slack_settings() -> 'destinations') d
                     where d ->> 'name' in ('made-up', 'leadership-private')), 'nothing invented';
  -- A client can't call the service role's registration.
  begin
    perform public.register_project_slack_channel(r, 'a31b4709-0000-4000-8000-000000000001',
      '{"id": "C0B47ZZZZ", "name": "made-up"}'::jsonb);
    raise exception 'register_project_slack_channel is the service role''s';
  exception when insufficient_privilege then null;
  end;
end $$;

-- R: a channel the app just made, listed by the service role from Slack's own answer (after the Owner's own
-- check), then connected by its destination: completions only, no threads.
reset role;
set role service_role;
do $$
declare
  r uuid := (select id from b47c_ids where name = 'r');
  dest uuid;
begin
  begin
    perform public.register_project_slack_channel(r, 'a31b4709-0000-4000-8000-000000000002',
      '{"id": "C0B47BBBB", "name": "r-feed", "is_private": true}'::jsonb);
    raise exception 'only an Owner of the project lists a made channel';
  exception when insufficient_privilege then null;
  end;
  dest := public.register_project_slack_channel(r, 'a31b4709-0000-4000-8000-000000000001',
    '{"id": "C0B47BBBB", "name": "#r-feed", "is_private": true}'::jsonb);
  assert dest = public.register_project_slack_channel(r, 'a31b4709-0000-4000-8000-000000000001',
    '{"id": "C0B47BBBB", "name": "r-feed", "is_private": true}'::jsonb), 'one destination per channel';
  insert into b47c_ids values ('rdest', dest);
end $$;
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', 'a31b4709-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  r uuid := (select id from b47c_ids where name = 'r');
  dest uuid := (select id from b47c_ids where name = 'rdest');
  result jsonb;
begin
  begin
    perform public.set_project_slack_channel(r, jsonb_build_object('destination_id', dest), array['completed', 'bogus'], false);
    raise exception 'an unknown kind should fail';
  exception when check_violation then null;
  end;
  result := public.set_project_slack_channel(r, jsonb_build_object('destination_id', dest), array['completed', 'completed'], false);
  assert result -> 'events' = '["completed"]'::jsonb and not (result ->> 'threaded')::boolean
    and (result -> 'channel' ->> 'is_private')::boolean and result -> 'channel' ->> 'name' = 'r-feed', format('R, got %s', result);
  assert exists (select 1 from jsonb_array_elements(public.slack_settings() -> 'destinations') d where d ->> 'name' = 'r-feed'),
    'a made channel joins the workspace''s list (automations can pick it)';
end $$;

select set_config('request.jwt.claim.sub', 'a31b4709-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
begin
  assert public.project_slack_channel((select id from b47c_ids where name = 'p')) -> 'channel' ->> 'name' = 'design',
    'a Viewer sees the channel';
  assert not public.can_manage_project_slack((select id from b47c_ids where name = 'p')), 'a Viewer can''t manage it';
end $$;
select set_config('request.jwt.claim.sub', 'a31b4709-0000-4000-8000-000000000004', false) is not null as ok \gset
do $$
begin
  assert public.project_slack_channel((select id from b47c_ids where name = 'p')) is null, 'a non-member sees nothing';
  perform public.clear_project_slack_channel((select id from b47c_ids where name = 'p'));
  raise exception 'a non-member should not clear it';
exception when insufficient_privilege then null;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Activity: a new task's card, then replies
-- ---------------------------------------------------------------------------------------------

select set_config('request.jwt.claim.sub', 'a31b4709-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  t uuid;
begin
  t := public.create_task((select id from b47c_ids where name = 'p'), (select id from b47c_ids where name = 's'), 'Spring <flyer>');
  update public.tasks set assignee_id = 'a31b4709-0000-4000-8000-000000000002', due_on = '2026-12-20' where id = t;
  insert into b47c_ids values ('t', t);
end $$;

reset role;
do $$
declare
  t uuid := (select id from b47c_ids where name = 't');
  o public.integration_outbox;
begin
  assert (select count(*) from public.integration_outbox where task_id = t) = 1,
    format('one post for the new task (its assignment and due date are on the card), got %s',
      (select string_agg(slack_activity, ', ') from public.integration_outbox where task_id = t));
  select * into o from public.integration_outbox where task_id = t;
  assert o.slack_activity = 'task_created' and o.channel = 'slack' and o.target_url = 'https://slack.com/api/chat.postMessage', 'a created post';
  assert o.slack_thread_key = t::text || ':C0B47AAAA', format('threaded per task and channel, got %s', o.slack_thread_key);
  assert o.target_hint = '#design' and o.headers ->> 'Authorization' = 'Bearer xoxb-4747-4747-abcdefghijklmnop', 'the channel, with the bot token';
  assert o.payload ->> 'channel' = 'C0B47AAAA' and (o.payload ->> 'unfurl_links')::boolean is false, 'to the channel';
  assert not o.payload ? 'thread_ts', 'the first post starts the thread';
  assert jsonb_array_length(o.payload -> 'blocks') = 3, format('a card, got %s', o.payload);
  assert o.payload ->> 'text' = '*Odette Owner* created this task', format('the line, got %s', o.payload ->> 'text');
  assert o.payload::text like '%Spring &lt;flyer&gt;%' and o.payload::text like '%Ed Editor%' and o.payload::text like '%Dec 20, 2026%',
    'the card shows the escaped title, the assignee, and the due date';
  assert o.payload::text like '%alhc-link:/projects/' || o.project_id || '?task=' || t || '%', 'links back to the task';
  assert o.project_id = (select id from b47c_ids where name = 'p'), 'the project of the channel';
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub', 'a31b4709-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  t uuid := (select id from b47c_ids where name = 't');
begin
  update public.tasks set assignee_id = 'a31b4709-0000-4000-8000-000000000003' where id = t;
  insert into public.comments (task_id, author_id, body) values (t, 'a31b4709-0000-4000-8000-000000000001', 'Use the <b>new</b> logo
second line');
end $$;

reset role;
do $$
declare
  t uuid := (select id from b47c_ids where name = 't');
  o public.integration_outbox;
begin
  select * into o from public.integration_outbox where task_id = t and slack_activity = 'assigned';
  assert found and o.payload ->> 'text' = '*Odette Owner* assigned this task to *Val Viewer*', format('assigned reply, got %s', o.payload);
  assert not o.payload ? 'blocks' and not o.payload ? 'thread_ts', 'a reply (its thread is added when claimed)';
  select * into o from public.integration_outbox where task_id = t and slack_activity = 'comment';
  assert found and o.payload ->> 'text' = '*Odette Owner* commented:' || chr(10) || '>Use the &lt;b&gt;new&lt;/b&gt; logo' || chr(10) || '>second line',
    format('comment reply, got %s', o.payload ->> 'text');
end $$;

-- Multi-homing: P and Q share #design (one post); R posts completions to its own channel, unthreaded.
set role authenticated;
select set_config('request.jwt.claim.sub', 'a31b4709-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  t uuid := (select id from b47c_ids where name = 't');
begin
  insert into public.task_projects (task_id, project_id) values (t, (select id from b47c_ids where name = 'q'));
  insert into public.task_projects (task_id, project_id) values (t, (select id from b47c_ids where name = 'r'));
end $$;
do $$
begin
  update public.tasks set completed_at = now() where id = (select id from b47c_ids where name = 't');
end $$;

reset role;
do $$
declare
  t uuid := (select id from b47c_ids where name = 't');
  o public.integration_outbox;
begin
  assert (select count(*) from public.integration_outbox where task_id = t and slack_activity = 'completed') = 2,
    'one completed post per distinct channel';
  select * into o from public.integration_outbox where task_id = t and slack_activity = 'completed' and payload ->> 'channel' = 'C0B47AAAA';
  assert o.project_id = (select id from b47c_ids where name = 'p') and o.slack_thread_key is not null and not o.payload ? 'blocks',
    'P (the first project) posts the reply to #design';
  select * into o from public.integration_outbox where task_id = t and slack_activity = 'completed' and payload ->> 'channel' = 'C0B47BBBB';
  assert o.project_id = (select id from b47c_ids where name = 'r') and o.slack_thread_key is null and o.payload ? 'blocks'
    and o.target_hint = '#r-feed', format('R posts a card, no thread, got %s', o.payload);
  assert not exists (select 1 from public.integration_outbox where task_id = t and payload ->> 'channel' = 'C0B47BBBB'
    and slack_activity <> 'completed'), 'R posts only what it chose';
end $$;

-- Turning a kind off in P: Q still wants due dates on the same channel, so Q posts them; off in both, none.
set role authenticated;
select set_config('request.jwt.claim.sub', 'a31b4709-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  result jsonb;
begin
  result := public.set_project_slack_channel((select id from b47c_ids where name = 'p'), null,
    array['task_created', 'assigned', 'completed', 'comment', 'approval_sent', 'approval_decided'], null);
  assert not result -> 'events' ? 'due_changed' and result -> 'channel' ->> 'name' = 'design', 'the channel stays, due dates off';
  update public.tasks set due_on = '2026-12-24' where id = (select id from b47c_ids where name = 't');
end $$;
reset role;
do $$
declare
  o public.integration_outbox;
begin
  select * into o from public.integration_outbox where task_id = (select id from b47c_ids where name = 't') and slack_activity = 'due_changed';
  assert found and o.project_id = (select id from b47c_ids where name = 'q'), 'Q still posts due dates to the shared channel';
  assert o.payload ->> 'text' = '*Odette Owner* set the due date of this task to Dec 24, 2026', format('due line, got %s', o.payload ->> 'text');
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', 'a31b4709-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
begin
  perform public.set_project_slack_channel((select id from b47c_ids where name = 'q'), null, array['completed'], null);
  update public.tasks set due_on = null where id = (select id from b47c_ids where name = 't');
end $$;
reset role;
do $$
begin
  assert (select count(*) from public.integration_outbox where task_id = (select id from b47c_ids where name = 't')
    and slack_activity = 'due_changed') = 1, 'off everywhere: no post';
end $$;

-- Subtasks post in their top-level task's thread; approvals; imports, copies, and private tasks post nothing.
set role authenticated;
select set_config('request.jwt.claim.sub', 'a31b4709-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  t uuid := (select id from b47c_ids where name = 't');
  sub uuid;
  plain uuid;
begin
  sub := public.create_subtask(t, 'Logo variants', null);
  insert into b47c_ids values ('sub', sub);
  plain := public.create_task((select id from b47c_ids where name = 'p'), (select id from b47c_ids where name = 's'), 'Approval me');
  insert into b47c_ids values ('plain', plain);
  perform public.create_private_task('Just mine');
end $$;
do $$
begin
  perform set_config('alhc.import_run_id', '00000000-0000-4000-8000-00000000b47c', true);
  perform public.create_task((select id from b47c_ids where name = 'p'), (select id from b47c_ids where name = 's'), 'Imported thing');
end $$;
do $$
begin
  perform set_config('alhc.copy_id', '00000000-0000-4000-8000-00000000b47d', true);
  perform public.create_task((select id from b47c_ids where name = 'p'), (select id from b47c_ids where name = 's'), 'Copied thing');
end $$;

reset role;
do $$
declare
  t uuid := (select id from b47c_ids where name = 't');
  o public.integration_outbox;
begin
  select * into o from public.integration_outbox where task_id = (select id from b47c_ids where name = 'sub');
  assert found and o.slack_activity = 'task_created' and o.slack_thread_key = t::text || ':C0B47AAAA', 'the subtask joins the parent''s thread';
  assert o.payload ->> 'text' like '*Odette Owner* added subtask <alhc-link:/projects/%?task=' || (select id from b47c_ids where name = 'sub') || '|Logo variants>',
    format('subtask line, got %s', o.payload ->> 'text');
  assert not exists (select 1 from public.integration_outbox o2 join public.tasks tk on tk.id = o2.task_id
    where tk.title in ('Imported thing', 'Copied thing', 'Just mine')), 'imports, copies, and private tasks post nothing';
end $$;

-- Approvals: a round sent, then decided.
insert into public.approval_rounds (task_id, round_number, sent_by)
values ((select id from b47c_ids where name = 'plain'), 2, 'a31b4709-0000-4000-8000-000000000001');
update public.approval_rounds set status = 'changes_requested', decided_by = 'a31b4709-0000-4000-8000-000000000002', decided_at = now()
where task_id = (select id from b47c_ids where name = 'plain');
do $$
declare
  o public.integration_outbox;
begin
  select * into o from public.integration_outbox where task_id = (select id from b47c_ids where name = 'plain') and slack_activity = 'approval_sent';
  assert found and o.payload ->> 'text' = '*Odette Owner* sent this task for approval (round 2)', format('sent, got %s', o.payload ->> 'text');
  select * into o from public.integration_outbox where task_id = (select id from b47c_ids where name = 'plain') and slack_activity = 'approval_decided';
  assert found and o.payload ->> 'text' = '*Ed Editor* requested changes on this task (round 2)', format('decided, got %s', o.payload ->> 'text');
end $$;

-- ---------------------------------------------------------------------------------------------
-- Threads: one row at a time, the thread's ts added at claim, recorded at completion
-- ---------------------------------------------------------------------------------------------

do $$
declare
  t uuid := (select id from b47c_ids where name = 't');
  first_row public.integration_outbox;
  second_row public.integration_outbox;
  claimed public.integration_outbox;
  key text := (select id from b47c_ids where name = 't')::text || ':C0B47AAAA';
begin
  select * into first_row from public.integration_outbox where slack_thread_key = key order by created_at, id limit 1;
  select * into second_row from public.integration_outbox where slack_thread_key = key order by created_at, id offset 1 limit 1;
  assert first_row.slack_activity = 'task_created' and second_row.slack_activity = 'assigned', 'queued in order';
  assert not exists (select 1 from public.claim_integration_outbox(10, second_row.id)), 'a reply waits for the post before it';
  select * into claimed from public.claim_integration_outbox(10, first_row.id);
  assert claimed.id = first_row.id and not claimed.payload ? 'thread_ts', 'the card goes first';
  assert not exists (select 1 from public.claim_integration_outbox(10, second_row.id)), 'still waiting while it sends';
  perform public.complete_integration_outbox(first_row.id, 'sent',
    '{"status": 200, "body": "{}", "slack": {"channel": "C0B47AAAA", "ts": "1764700000.000100"}}'::jsonb, null);
  assert (select thread_ts from public.slack_task_threads where thread_key = key) = '1764700000.000100'
    and (select task_id from public.slack_task_threads where thread_key = key) = t, 'the thread is recorded';
  select * into claimed from public.claim_integration_outbox(10, second_row.id);
  assert claimed.id = second_row.id and claimed.payload ->> 'thread_ts' = '1764700000.000100', format('the reply joins the thread, got %s', claimed.payload);
  perform public.complete_integration_outbox(second_row.id, 'sent',
    '{"status": 200, "body": "{}", "slack": {"channel": "C0B47AAAA", "ts": "1764700001.000200"}}'::jsonb, null);
  assert (select count(*) from public.slack_task_threads where thread_key = key) = 1
    and (select thread_ts from public.slack_task_threads where thread_key = key) = '1764700000.000100', 'a reply never becomes the thread';
end $$;

-- A new event once the thread exists carries the ts from the start; a failed channel post writes no story.
set role authenticated;
select set_config('request.jwt.claim.sub', 'a31b4709-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
begin
  insert into public.comments (task_id, author_id, body) values ((select id from b47c_ids where name = 't'), 'a31b4709-0000-4000-8000-000000000001', 'Later note');
end $$;
reset role;
do $$
declare
  o public.integration_outbox;
  claimed public.integration_outbox;
begin
  select * into o from public.integration_outbox where task_id = (select id from b47c_ids where name = 't') and payload ->> 'text' like '%Later note%';
  assert o.payload ->> 'thread_ts' = '1764700000.000100', format('thread known at queue time, got %s', o.payload);
  -- An unthreaded row (R) claims without waiting.
  select * into o from public.integration_outbox where payload ->> 'channel' = 'C0B47BBBB';
  update public.integration_outbox set max_attempts = 1 where id = o.id;
  select * into claimed from public.claim_integration_outbox(10, o.id);
  assert claimed.id = o.id, 'an unthreaded row claims';
  perform public.complete_integration_outbox(o.id, 'error', '{"status": 200, "body": "{\"ok\":false}"}'::jsonb, 'Slack: the channel is archived');
  assert (select status from public.integration_outbox where id = o.id) = 'failed', 'failed after its last try';
  assert not exists (select 1 from public.task_stories s where s.kind = 'integration_failed' and s.data ->> 'outbox_id' = o.id::text),
    'a channel feed failure stays in the delivery log, not the task''s activity';
  assert not exists (select 1 from public.slack_task_threads where slack_channel_id = 'C0B47BBBB'), 'no thread for an unthreaded channel';
end $$;

-- The delivery log names channel posts; clearing the channel stops new posts.
set role authenticated;
select set_config('request.jwt.claim.sub', 'a31b4709-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  p uuid := (select id from b47c_ids where name = 'p');
begin
  assert exists (select 1 from public.list_integration_deliveries(p, 200) d where d.rule_name = 'Project channel'
    and d.target_hint = '#design'), 'the log names the project channel';
  perform public.clear_project_slack_channel(p);
  assert public.project_slack_channel(p) is null, 'cleared';
  perform public.create_task(p, (select id from b47c_ids where name = 's'), 'After the channel left');
end $$;
reset role;
do $$
begin
  assert not exists (select 1 from public.integration_outbox o join public.tasks tk on tk.id = o.task_id
    where tk.title = 'After the channel left'), 'no posts once the channel is off';
end $$;

-- Connecting it again counts as new; events default to every kind again only for a fresh row.
set role authenticated;
select set_config('request.jwt.claim.sub', 'a31b4709-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  result jsonb;
begin
  result := public.set_project_slack_channel((select id from b47c_ids where name = 'p'),
    jsonb_build_object('destination_id', (select (d ->> 'id')::uuid from jsonb_array_elements(public.slack_settings() -> 'destinations') d
                                          where d ->> 'name' = 'design')), null, null);
  assert result -> 'channel' ->> 'name' = 'design', 'connected again';
  perform public.clear_project_slack_channel((select id from b47c_ids where name = 'p'));
  perform public.clear_project_slack_channel((select id from b47c_ids where name = 'q'));
  perform public.clear_project_slack_channel((select id from b47c_ids where name = 'r'));
  perform public.manage_slack_workspace('disconnect', '{}'::jsonb);
end $$;

reset role;
select set_config('request.jwt.claim.sub', '', false) is not null as ok \gset
select 'dec3 batch47 slack channels smoke: all assertions passed' as result;
