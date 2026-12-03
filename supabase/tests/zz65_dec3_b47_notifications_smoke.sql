-- Dec 3 batch 47, slice S4 (20261203040000_dec3_b47_notifications_a.sql): the "Someone asks you to approve" kind,
-- approvers told when they're made an approver, mutes (one check for every channel), and email mute links.
--   a3100470…01 b47n-owner@example.com     Oo Owner     (owns P and P2)
--   a3100470…02 b47n-editor@example.com    Ed Editor    (Editor of P; sets approvals up)
--   a3100470…03 b47n-approver@example.com  Al Approver  (Editor of P and P3; is made an approver; mutes)
--   a3100470…04 b47n-second@example.com    Se Second    (Editor of P; added while a round is pending)
--   a3100470…05 b47n-outsider@example.com  Ou Outsider  (no project; asks to join P)

\set ON_ERROR_STOP 1

create temporary table b47n_ids (name text primary key, id uuid) on commit preserve rows;
create temporary table b47n_tokens (name text primary key, token text) on commit preserve rows;
grant all on b47n_ids, b47n_tokens to authenticated, anon, service_role;

insert into public.allowed_emails (email, note) values
  ('b47n-owner@example.com', 'batch 47'), ('b47n-editor@example.com', 'batch 47'),
  ('b47n-approver@example.com', 'batch 47'), ('b47n-second@example.com', 'batch 47'),
  ('b47n-outsider@example.com', 'batch 47');
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('a3100475-0000-4000-8000-000000000001', 'b47n-owner@example.com', now(), '{"full_name":"Oo Owner"}'),
  ('a3100475-0000-4000-8000-000000000002', 'b47n-editor@example.com', now(), '{"full_name":"Ed Editor"}'),
  ('a3100475-0000-4000-8000-000000000003', 'b47n-approver@example.com', now(), '{"full_name":"Al Approver"}'),
  ('a3100475-0000-4000-8000-000000000004', 'b47n-second@example.com', now(), '{"full_name":"Se Second"}'),
  ('a3100475-0000-4000-8000-000000000005', 'b47n-outsider@example.com', now(), '{"full_name":"Ou Outsider"}');

-- 0. Shape and grants: nothing for anon; the mute RPCs are invoker; the link calls are the only new client
--    definers; the shared checks and the link maker are internal / service role; mute links unreadable.
do $$
begin
  assert has_function_privilege('authenticated', 'public.mute_notifications(text,uuid,uuid,text)', 'execute'), 'client call';
  assert has_function_privilege('authenticated', 'public.unmute_notifications(uuid)', 'execute'), 'client call';
  assert not (select prosecdef from pg_proc where oid = 'public.mute_notifications(text,uuid,uuid,text)'::regprocedure), 'invoker';
  assert not (select prosecdef from pg_proc where oid = 'public.unmute_notifications(uuid)'::regprocedure), 'invoker';
  assert has_function_privilege('authenticated', 'public.notification_mute_link_info(text)', 'execute'), 'client definer';
  assert has_function_privilege('authenticated', 'public.use_notification_mute_link(text,text)', 'execute'), 'client definer';
  assert not has_function_privilege('anon', 'public.notification_mute_link_info(text)', 'execute'), 'not anon';
  assert not has_function_privilege('anon', 'public.use_notification_mute_link(text,text)', 'execute'), 'not anon';
  assert not has_function_privilege('anon', 'public.mute_notifications(text,uuid,uuid,text)', 'execute'), 'not anon';
  assert not has_function_privilege('authenticated', 'public.notification_muted(uuid,text,uuid,uuid)', 'execute'), 'internal';
  assert not has_function_privilege('authenticated', 'public.inbox_item_muted(public.inbox_items)', 'execute'), 'internal';
  assert not has_function_privilege('authenticated', 'public.on_task_approver_change()', 'execute'), 'trigger';
  assert not has_function_privilege('authenticated', 'public.notification_mute_link_row(text)', 'execute'), 'internal';
  assert not has_function_privilege('authenticated', 'public.create_notification_mute_link(uuid,uuid,uuid,text,text,uuid)', 'execute'), 'service only';
  assert has_function_privilege('service_role', 'public.create_notification_mute_link(uuid,uuid,uuid,text,text,uuid)', 'execute'), 'service';
  assert not has_function_privilege('authenticated', 'public.notification_should_send(uuid,text,uuid,uuid,text)', 'execute'), 'service only';
  assert has_function_privilege('service_role', 'public.notification_should_send(uuid,text,uuid,uuid,text)', 'execute'), 'service';
  assert has_function_privilege('service_role', 'public.notification_muted(uuid,text,uuid,uuid)', 'execute'), 'service can ask';
  assert not has_table_privilege('authenticated', 'public.notification_mute_links', 'select'), 'links: no client access';
  assert not has_table_privilege('anon', 'public.notification_mutes', 'select'), 'nothing for anon';
  assert not has_table_privilege('anon', 'public.notification_preferences', 'select'), 'nothing for anon';
  assert not has_table_privilege('authenticated', 'public.notification_mutes', 'truncate'), 'no truncate';
  assert not has_table_privilege('authenticated', 'public.notification_preferences', 'truncate'), 'no truncate';
  assert not has_column_privilege('authenticated', 'public.notification_mutes', 'profile_id', 'update'), 'only removal';
  assert has_column_privilege('authenticated', 'public.notification_mutes', 'deleted_at', 'update'), 'removal';

  -- Kinds and categories.
  assert public.notification_kind_known('approval_request') and public.notification_kind_known('approval')
    and not public.notification_kind_known('nope') and not public.notification_kind_known(null), 'known kinds';
  assert public.notification_category('approval_requested', '{}') = 'approval_request', 'requests are their own kind';
  assert public.notification_category('approval_requested', '{"event":"approver_added"}') = 'approval_request', 'and being made an approver';
  assert public.notification_category('approval_decided', '{}') = 'approval', 'decisions stay "approval"';
end $$;

-- Projects: P (Owner; Editor, Approver, Second as Editors), P2 (Owner only), P3 (Owner; Approver as Editor).
set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  p uuid; s uuid; p2 uuid; s2 uuid; p3 uuid; s3 uuid;
begin
  insert into public.projects (workspace_id, name) values ('00000000-0000-4000-8000-000000000001', 'B47N P') returning id into p;
  insert into public.sections (project_id, name) values (p, 'Doing') returning id into s;
  insert into public.projects (workspace_id, name) values ('00000000-0000-4000-8000-000000000001', 'B47N P2') returning id into p2;
  insert into public.sections (project_id, name) values (p2, 'Doing') returning id into s2;
  insert into public.projects (workspace_id, name) values ('00000000-0000-4000-8000-000000000001', 'B47N P3') returning id into p3;
  insert into public.sections (project_id, name) values (p3, 'Doing') returning id into s3;
  perform public.add_project_member(p, 'b47n-editor@example.com', 'editor');
  perform public.add_project_member(p, 'b47n-approver@example.com', 'editor');
  perform public.add_project_member(p, 'b47n-second@example.com', 'editor');
  perform public.add_project_member(p3, 'b47n-approver@example.com', 'editor');
  insert into b47n_ids values ('p', p), ('s', s), ('p2', p2), ('s2', s2), ('p3', p3), ('s3', s3);
  insert into b47n_ids values ('secret', public.create_task(p2, s2, 'B47N secret'));
  insert into b47n_ids values ('multi', public.create_task(p3, s3, 'B47N multi-homed'));
  insert into public.task_projects (task_id, project_id, section_id)
  values ((select id from b47n_ids where name = 'multi'), p, s);
end $$;

-- Ed makes tasks: plain ones, and approval tasks (kind set, no approvers yet).
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
declare
  label text;
  t uuid;
begin
  foreach label in array array['a1', 'a2', 'a3', 'plain', 'plain2', 'linked', 'digest'] loop
    t := public.create_task((select id from b47n_ids where name = 'p'), (select id from b47n_ids where name = 's'), 'B47N ' || label);
    insert into b47n_ids values (label, t);
  end loop;
  update public.tasks set kind = 'approval' where id in (select id from b47n_ids where name in ('a1', 'a2', 'a3'));
  insert into b47n_ids values ('sub', public.create_subtask((select id from b47n_ids where name = 'plain'), 'B47N sub', null));
  insert into public.task_followers (task_id, profile_id)
  values ((select id from b47n_ids where name = 'plain2'), 'a3100475-0000-4000-8000-000000000003');
end $$;

-- 1. Settings: the new kind defaults, no fallback to the old Approvals row (review F9), the new table, and its guard.
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
declare
  me uuid := 'a3100475-0000-4000-8000-000000000003';
begin
  reset role;
  assert public.notification_wanted(me, 'approval_request', 'inbox'), 'requests reach the Inbox by default';
  assert not public.notification_wanted(me, 'approval_request', 'email'), 'no request emails by default';
  -- Dec 3 batch 47 (S10): Slack is on by default for what a person acts on (only linked people get DMs).
  assert public.notification_wanted(me, 'approval_request', 'slack'), 'Slack requests are on by default';
  assert not public.notification_wanted(me, 'completed', 'slack'), 'other Slack switches are off by default';
  set local role authenticated;
  perform public.set_notification_setting('approval', 'email', true);
  perform public.set_notification_setting('approval', 'inbox', false);
  reset role;
  -- Review F9: the Approvals row is about decisions; requests keep their own default.
  assert not public.notification_wanted(me, 'approval_request', 'email'), 'the Approvals email switch never turns request emails on';
  assert public.notification_wanted(me, 'approval_request', 'inbox'), 'turning off decisions in the Inbox keeps requests on';
  assert not public.notification_wanted(me, 'approval', 'inbox'), 'decisions are off';
  set local role authenticated;
  perform public.set_notification_setting('approval', 'inbox', true);
  reset role;
  set local role authenticated;
  perform public.set_notification_setting('approval_request', 'email', false);
  assert (select enabled from public.notification_preferences where kind = 'approval_request' and channel = 'email') = false,
    'the new kind is stored in notification_preferences';
  reset role;
  assert not public.notification_wanted(me, 'approval_request', 'email'), 'the new row wins';
  assert public.notification_wanted(me, 'approval', 'email'), 'decisions keep the old row';
  set local role authenticated;
  perform public.set_notification_setting('assigned', 'slack', true);
  reset role;
  assert public.notification_wanted(me, 'assigned', 'slack'), 'Slack switches land in notification_preferences';
  set local role authenticated;
  perform public.set_notification_setting('approval_request', 'email', true);
  begin
    perform public.set_notification_setting('nope', 'inbox', true);
    assert false, 'unknown kind refused';
  exception when check_violation then null;
  end;
  begin
    insert into public.notification_preferences (kind, channel, enabled) values ('nope', 'inbox', true);
    assert false, 'the guard refuses unknown kinds';
  exception when check_violation then null;
  end;
  begin
    insert into public.notification_preferences (kind, channel, enabled) values ('comment', 'email', true);
    assert false, 'the comment email switch stays on the profile';
  exception when check_violation then null;
  end;
  begin
    insert into public.notification_preferences (profile_id, kind, channel, enabled)
    values ('a3100475-0000-4000-8000-000000000002', 'mention', 'slack', true);
    -- The guard makes the row the caller's.
    assert (select profile_id from public.notification_preferences where kind = 'mention' and channel = 'slack') = me,
      'a row is always the writer''s';
  end;
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
begin
  assert not exists (select 1 from public.notification_preferences), 'nobody reads another person''s switches';
  update public.notification_preferences set enabled = false;
  reset role;
  assert (select enabled from public.notification_preferences
    where profile_id = 'a3100475-0000-4000-8000-000000000003' and kind = 'assigned' and channel = 'slack'), 'nor changes them';
end $$;

-- 2. Approvers hear when they're made an approver (note 3): Ed sets up a1 with Al and himself.
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000002', false) is not null as ok \gset
select public.set_task_approvers((select id from b47n_ids where name = 'a1'),
  array['a3100475-0000-4000-8000-000000000003', 'a3100475-0000-4000-8000-000000000002']::uuid[], 'any', current_date + 3) is null as ok \gset
reset role;
do $$
declare
  a1 uuid := (select id from b47n_ids where name = 'a1');
  item public.inbox_items;
begin
  select * into item from public.inbox_items
  where task_id = a1 and recipient_id = 'a3100475-0000-4000-8000-000000000003' and kind = 'approval_requested';
  assert found, 'the approver is told';
  assert item.data ->> 'event' = 'approver_added' and item.actor_id = 'a3100475-0000-4000-8000-000000000002',
    'as "made you an approver", from whoever set it up';
  assert item.data ->> 'mode' = 'any' and item.data ->> 'due_on' = (current_date + 3)::text,
    'with how they decide and when (read once the setup''s transaction is done)';
  assert (select count(*) from public.inbox_items where task_id = a1 and kind = 'approval_requested') = 1,
    'not the person who set it up (one item only)';
  assert (select count(*) from public.email_outbox
    where to_profile_id = 'a3100475-0000-4000-8000-000000000003' and payload ->> 'kind' = 'notification'
      and payload ->> 'task_id' = a1::text and payload ->> 'category' = 'approval_request') = 1,
    'the approver asked for request emails: one is queued';
  insert into b47n_ids values ('a1_email', (select id from public.email_outbox
    where to_profile_id = 'a3100475-0000-4000-8000-000000000003' and payload ->> 'task_id' = a1::text and payload ->> 'kind' = 'notification'));
  assert public.notification_email_block_reason((select id from b47n_ids where name = 'a1_email')) is null, 'and would go out';
end $$;

-- Taken off again: the note is put away and the queued email doesn't go.
set role authenticated;
select public.set_task_approvers((select id from b47n_ids where name = 'a1'),
  array['a3100475-0000-4000-8000-000000000002']::uuid[], 'any', current_date + 3) is null as ok \gset
reset role;
do $$
begin
  assert (select read_at is not null and archived_at is not null from public.inbox_items
    where task_id = (select id from b47n_ids where name = 'a1') and recipient_id = 'a3100475-0000-4000-8000-000000000003'),
    'the "made you an approver" item is read and archived';
  assert public.notification_email_block_reason((select id from b47n_ids where name = 'a1_email'))
    in ('Not sent: already read in the Inbox', 'Not sent: no longer an approver of this task'), 'the email is stopped';
end $$;

-- Added back, then the round starts: the round's request arrives (category approval_request) as before.
set role authenticated;
select public.set_task_approvers((select id from b47n_ids where name = 'a1'),
  array['a3100475-0000-4000-8000-000000000003']::uuid[], 'any', null) is null as ok \gset
select public.send_for_approval((select id from b47n_ids where name = 'a1'), 'Final copy', null, false, 'complete', null) is not null as ok \gset
-- While the round is pending, the Owner adds Se: Se gets the round's request, not "made you an approver".
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000001', false) is not null as ok \gset
select public.set_task_approvers((select id from b47n_ids where name = 'a1'),
  array['a3100475-0000-4000-8000-000000000003', 'a3100475-0000-4000-8000-000000000004']::uuid[], 'any', null) is null as ok \gset
reset role;
do $$
declare
  a1 uuid := (select id from b47n_ids where name = 'a1');
begin
  assert (select count(*) from public.inbox_items where task_id = a1 and recipient_id = 'a3100475-0000-4000-8000-000000000003'
    and kind = 'approval_requested' and data ? 'approval_id') = 1, 'the round''s request reaches the approver';
  assert (select count(*) from public.inbox_items where task_id = a1 and recipient_id = 'a3100475-0000-4000-8000-000000000004'
    and kind = 'approval_requested') = 1, 'an approver added during a round gets one item';
  assert (select data ? 'approval_id' and not data ? 'event' from public.inbox_items where task_id = a1
    and recipient_id = 'a3100475-0000-4000-8000-000000000004' and kind = 'approval_requested'), 'the round''s request';
  assert exists (select 1 from public.email_outbox where to_profile_id = 'a3100475-0000-4000-8000-000000000003'
    and payload ->> 'task_id' = a1::text and payload ->> 'category' = 'approval_request' and payload -> 'data' ? 'approval_id'),
    'the round''s request email has the new category';
end $$;

-- A repeating task's next occurrence carries approvers over quietly; plain tasks and copies never notify.
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
declare
  t uuid;
begin
  t := public.create_task((select id from b47n_ids where name = 'p'), (select id from b47n_ids where name = 's'), 'B47N next occurrence');
  reset role;
  update public.tasks set kind = 'approval', recurrence_seq = 2 where id = t;
  insert into public.task_approvers (task_id, profile_id) values (t, 'a3100475-0000-4000-8000-000000000003');
  assert not exists (select 1 from public.inbox_items where task_id = t), 'a next occurrence tells nobody';
  insert into public.task_approvers (task_id, profile_id)
  values ((select id from b47n_ids where name = 'plain'), 'a3100475-0000-4000-8000-000000000003');
  assert not exists (select 1 from public.inbox_items where task_id = (select id from b47n_ids where name = 'plain')
    and kind = 'approval_requested'), 'only approval tasks';
end $$;

-- 3. Mutes (note 12): own rows, only what you can open, idempotent, final removal.
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000003', false) is not null as ok \gset
set role authenticated;
do $$
declare
  r jsonb;
  again jsonb;
begin
  r := public.mute_notifications('task', (select id from b47n_ids where name = 'plain'), null, 'inbox');
  assert r ->> 'label' = 'B47N plain' and r ->> 'scope' = 'task' and (r ->> 'created')::boolean, 'muted, with its name';
  again := public.mute_notifications('task', (select id from b47n_ids where name = 'plain'), null, 'inbox');
  assert again ->> 'mute_id' = r ->> 'mute_id' and not (again ->> 'created')::boolean, 'muting again returns the same mute';
  insert into b47n_ids values ('mute_plain', (r ->> 'mute_id')::uuid);
  begin
    perform public.mute_notifications('task', (select id from b47n_ids where name = 'secret'), null, 'inbox');
    assert false, 'can''t mute a task you can''t open';
  exception when no_data_found then null;
  end;
  begin
    perform public.mute_notifications('project', null, (select id from b47n_ids where name = 'p2'), 'inbox');
    assert false, 'can''t mute a project you can''t open';
  exception when no_data_found then null;
  end;
  begin
    perform public.mute_notifications('everything', null, null, 'inbox');
    assert false, 'scope checked';
  exception when check_violation then null;
  end;
  begin
    update public.notification_mutes set task_id = (select id from b47n_ids where name = 'plain2')
    where id = (select id from b47n_ids where name = 'mute_plain');
    assert false, 'a mute never moves';
  exception when insufficient_privilege then null;
  end;
  assert (select source from public.notification_mutes where id = (select id from b47n_ids where name = 'mute_plain')) = 'inbox', 'source kept';
end $$;

select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
begin
  assert not exists (select 1 from public.notification_mutes), 'nobody reads another person''s mutes';
  begin
    perform public.unmute_notifications((select id from b47n_ids where name = 'mute_plain'));
    assert false, 'nor removes them';
  exception when no_data_found then null;
  end;
end $$;

-- The one check: the task, its subtasks, the project (given, or any project of a multi-homed task).
reset role;
do $$
declare
  al uuid := 'a3100475-0000-4000-8000-000000000003';
begin
  assert public.notification_muted(al, 'assigned', (select id from b47n_ids where name = 'plain'), null), 'the task';
  assert public.notification_muted(al, 'assigned', (select id from b47n_ids where name = 'sub'), null), 'its subtask';
  assert not public.notification_muted(al, 'assigned', (select id from b47n_ids where name = 'plain2'), null), 'not other tasks';
  assert not public.notification_muted('a3100475-0000-4000-8000-000000000002', 'assigned', (select id from b47n_ids where name = 'plain'), null),
    'not other people';
  assert not public.notification_muted(al, 'assigned', null, null), 'nothing to match';
  assert public.notification_should_send(al, 'assigned', (select id from b47n_ids where name = 'plain2'), null, 'slack'), 'wanted, not muted';
  assert not public.notification_should_send(al, 'assigned', (select id from b47n_ids where name = 'plain'), null, 'slack'), 'muted';
  assert not public.notification_should_send(al, 'completed', (select id from b47n_ids where name = 'plain2'), null, 'slack'), 'not wanted';
end $$;

-- Hooks: Ed assigns the muted task to Al and comments on it (Al follows): nothing stored, nothing queued.
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000002', false) is not null as ok \gset
set role authenticated;
insert into public.task_followers (task_id, profile_id)
values ((select id from b47n_ids where name = 'plain'), 'a3100475-0000-4000-8000-000000000003');
update public.tasks set assignee_id = 'a3100475-0000-4000-8000-000000000003' where id = (select id from b47n_ids where name = 'plain');
insert into public.comments (task_id, body) values ((select id from b47n_ids where name = 'plain'), 'Muted, hopefully @Al Approver');
insert into public.comments (task_id, body) values ((select id from b47n_ids where name = 'plain2'), 'Not muted');
update public.tasks set assignee_id = 'a3100475-0000-4000-8000-000000000003' where id = (select id from b47n_ids where name = 'plain2');
reset role;
do $$
declare
  al uuid := 'a3100475-0000-4000-8000-000000000003';
  plain uuid := (select id from b47n_ids where name = 'plain');
  plain2 uuid := (select id from b47n_ids where name = 'plain2');
begin
  assert not exists (select 1 from public.inbox_items where recipient_id = al and task_id = plain), 'no Inbox item on a muted task';
  assert not exists (select 1 from public.email_outbox where to_profile_id = al and task_id = plain and comment_id is not null),
    'no comment email on a muted task';
  assert exists (select 1 from public.inbox_items where recipient_id = al and task_id = plain2 and kind = 'assigned'), 'others still arrive';
  assert exists (select 1 from public.email_outbox where to_profile_id = al and task_id = plain2 and comment_id is not null),
    'and their comment emails';
  insert into b47n_ids values ('plain2_comment_email', (select id from public.email_outbox
    where to_profile_id = al and task_id = plain2 and comment_id is not null));
end $$;

-- Muted after queueing: the comment email and the notification email are stopped at send time.
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000002', false) is not null as ok \gset
set role authenticated;
select public.set_task_approvers((select id from b47n_ids where name = 'a2'),
  array['a3100475-0000-4000-8000-000000000003']::uuid[], 'any', null) is null as ok \gset
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000003', false) is not null as ok \gset
select (public.mute_notifications('task', (select id from b47n_ids where name = 'plain2'), null, 'email') ->> 'mute_id') is not null as ok \gset
select (public.mute_notifications('task', (select id from b47n_ids where name = 'a2'), null, 'email') ->> 'mute_id') is not null as ok \gset
reset role;
do $$
declare
  al uuid := 'a3100475-0000-4000-8000-000000000003';
  e uuid;
begin
  assert public.comment_email_block_reason((select id from b47n_ids where name = 'plain2_comment_email'))
    = 'Not sent: the recipient muted this task or project', 'a queued comment email stops';
  select id into e from public.email_outbox where to_profile_id = al and payload ->> 'kind' = 'notification'
    and payload ->> 'task_id' = (select id from b47n_ids where name = 'a2')::text;
  assert e is not null, 'the a2 request email was queued before the mute';
  assert public.notification_email_block_reason(e) = 'Not sent: the recipient muted this task or project', 'and stops';
end $$;

-- Project mutes: status updates, and a multi-homed task (home P3) through P; access requests still arrive.
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000003', false) is not null as ok \gset
set role authenticated;
select (public.mute_notifications('project', null, (select id from b47n_ids where name = 'p'), 'inbox') ->> 'mute_id') is not null as ok \gset
reset role;
do $$
begin
  assert public.notification_muted('a3100475-0000-4000-8000-000000000003', 'assigned',
    (select id from b47n_ids where name = 'multi'), (select id from b47n_ids where name = 'p3')),
    'a project mute covers every task in it, wherever else it lives';
end $$;
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000001', false) is not null as ok \gset
set role authenticated;
select public.set_project_status((select id from b47n_ids where name = 'p'), 'at_risk', 'Behind') is null as ok \gset
select (public.mute_notifications('project', null, (select id from b47n_ids where name = 'p'), 'inbox') ->> 'mute_id') is not null as ok \gset
-- Review F14: turning off Automation notifications (the kind of access requests) never hides them either.
do $$ begin perform public.set_notification_setting('rule', 'inbox', false); end $$;
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000005', false) is not null as ok \gset
select public.request_project_access((select id from b47n_ids where name = 'p')) = 'requested' as ok \gset
reset role;
do $$
begin
  assert not exists (select 1 from public.inbox_items where recipient_id = 'a3100475-0000-4000-8000-000000000003'
    and status_update_id is not null and kind = 'status_update'
    and status_update_id in (select id from public.project_status_updates where project_id = (select id from b47n_ids where name = 'p'))),
    'a muted project''s status updates stay out of the Inbox';
  assert exists (select 1 from public.inbox_items where recipient_id = 'a3100475-0000-4000-8000-000000000002'
    and kind = 'status_update'), 'other members still hear';
  assert exists (select 1 from public.inbox_items where recipient_id = 'a3100475-0000-4000-8000-000000000001'
    and data ? 'access_request'), 'an Owner who muted the project (and turned off Automation notifications) still sees who asks to join';
end $$;
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000001', false) is not null as ok \gset
set role authenticated;
do $$ begin perform public.set_notification_setting('rule', 'inbox', true); end $$;
reset role;

-- Unmute: removal is final for the row; the next one arrives again.
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000003', false) is not null as ok \gset
set role authenticated;
do $$
declare
  m uuid := (select id from public.notification_mutes where scope = 'project' and deleted_at is null);
begin
  perform public.unmute_notifications(m);
  perform public.unmute_notifications(m);
  assert (select deleted_at is not null from public.notification_mutes where id = m), 'removed';
  begin
    update public.notification_mutes set deleted_at = null where id = m;
    assert false, 'removal is final';
  exception when check_violation then null;
  end;
end $$;
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000001', false) is not null as ok \gset
select public.set_project_status((select id from b47n_ids where name = 'p'), 'on_track', 'Back') is null as ok \gset
reset role;
do $$
begin
  assert exists (select 1 from public.inbox_items i join public.project_status_updates u on u.id = i.status_update_id
    where i.recipient_id = 'a3100475-0000-4000-8000-000000000003' and u.note = 'Back'), 'unmuted: it arrives again';
end $$;

-- Digests skip items on a task muted after they were stored.
reset role;
do $$
declare
  al uuid := 'a3100475-0000-4000-8000-000000000003';
  t uuid := (select id from b47n_ids where name = 'digest');
  item uuid;
  e uuid;
begin
  perform set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000002', true);
  update public.tasks set assignee_id = al where id = t;
  select id into item from public.inbox_items where recipient_id = al and task_id = t and kind = 'assigned';
  assert item is not null, 'stored before the mute';
  insert into public.email_outbox (task_id, to_email, template, subject, payload, to_profile_id)
  values (null, 'b47n-approver@example.com', 'custom', 'Digest',
    jsonb_build_object('kind', 'digest', 'item_ids', jsonb_build_array(item::text), 'task_ids', '[]'::jsonb), al)
  returning id into e;
  assert public.digest_has_items(e), 'in the digest while not muted';
  insert into public.notification_mutes (profile_id, scope, task_id, source) values (al, 'task', t, 'settings');
  assert not public.digest_has_items(e), 'muted: the digest has nothing';
  assert not exists (select 1 from public.digest_email_items(e)), 'and lists nothing';
end $$;

-- 4. Mute links: made by the drain only; the page reads, only its button acts, only for its own person.
set role service_role;
insert into b47n_tokens values ('link', public.create_notification_mute_link('a3100475-0000-4000-8000-000000000003',
  (select id from b47n_ids where name = 'linked'), (select id from b47n_ids where name = 'p'), 'assigned', 'email', null));
insert into b47n_tokens values ('secret_link', public.create_notification_mute_link('a3100475-0000-4000-8000-000000000003',
  (select id from b47n_ids where name = 'secret'), (select id from b47n_ids where name = 'p2'), 'assigned', 'email', null));
reset role;
do $$
begin
  assert (select token from b47n_tokens where name = 'link') ~ '^alhc_mute_[0-9a-f]{64}$', 'a token';
  assert not exists (select 1 from public.notification_mute_links where token_hash = (select token from b47n_tokens where name = 'link')),
    'only its hash is kept';
  assert (select expires_at between now() + interval '6 days 23 hours' and now() + interval '7 days 1 minute'
    from public.notification_mute_links order by created_at desc limit 1), 'for 7 days';
  assert public.create_notification_mute_link('a3100475-0000-4000-8000-000000000003', null, null, 'assigned', 'email', null) is null,
    'nothing to mute, no link';
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
declare
  info jsonb := public.notification_mute_link_info((select token from b47n_tokens where name = 'link'));
begin
  assert info = '{"status":"other_person"}'::jsonb, 'someone else''s link says only that';
  assert public.use_notification_mute_link((select token from b47n_tokens where name = 'link'), 'task') ->> 'status' = 'other_person',
    'and does nothing';
  assert public.notification_mute_link_info('alhc_mute_nothing') ->> 'status' = 'unknown', 'malformed';
  assert public.notification_mute_link_info('alhc_mute_' || repeat('a', 64)) ->> 'status' = 'unknown', 'unknown';
end $$;
select set_config('request.jwt.claim.sub', 'a3100475-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
declare
  tok text := (select t.token from b47n_tokens t where t.name = 'link');
  info jsonb := public.notification_mute_link_info(tok);
  used jsonb;
  again jsonb;
begin
  assert info ->> 'status' = 'ok' and info -> 'task' ->> 'title' = 'B47N linked' and info -> 'project' ->> 'name' = 'B47N P',
    'the page names the task and project';
  assert not (info -> 'muted' ->> 'project')::boolean, 'not muted yet';
  assert not exists (select 1 from public.notification_mutes where project_id = (select id from b47n_ids where name = 'p') and deleted_at is null),
    'opening it changed nothing';
  used := public.use_notification_mute_link(tok, 'project');
  assert used ->> 'status' = 'muted' and used ->> 'label' = 'B47N P', 'the button mutes';
  assert (select source from public.notification_mutes where id = (used ->> 'mute_id')::uuid) = 'email', 'from the email';
  again := public.use_notification_mute_link(tok, 'project');
  assert again ->> 'mute_id' = used ->> 'mute_id', 'using it again returns the same mute';
  assert (public.notification_mute_link_info(tok) -> 'muted' ->> 'project')::boolean, 'and the page knows';
  info := public.notification_mute_link_info((select t.token from b47n_tokens t where t.name = 'secret_link'));
  assert info ->> 'status' = 'ok' and info -> 'task' = 'null'::jsonb and info -> 'project' = 'null'::jsonb,
    'names the caller can''t open are left out';
  assert public.use_notification_mute_link((select t.token from b47n_tokens t where t.name = 'secret_link'), 'task') ->> 'status' = 'no_access',
    'and can''t be muted';
  perform public.unmute_notifications((used ->> 'mute_id')::uuid);
end $$;
reset role;
update public.notification_mute_links set expires_at = now() - interval '1 minute';
set role authenticated;
do $$
begin
  assert public.notification_mute_link_info((select token from b47n_tokens where name = 'link')) ->> 'status' = 'expired', 'expired';
  assert public.use_notification_mute_link((select token from b47n_tokens where name = 'link'), 'task') ->> 'status' = 'expired',
    'and does nothing';
end $$;
reset role;
select set_config('request.jwt.claim.sub', '', false) is not null as ok \gset
