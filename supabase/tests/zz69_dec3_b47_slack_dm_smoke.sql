-- Dec 3 batch 47, Slack DMs and inbound (20261203110000_dec3_b47_slack_dm_a.sql, Avi's notes 15 and 16):
--   queue_notification_slack from the Inbox pipeline → slack_dm_outbox (no client access); claim_slack_dms /
--   complete_slack_dm (service role) with a send-time check; create_task_from_slack and
--   record_slack_thread_reply (service role) for the verified Slack routes; the echo guard.
--   a3100690…01 b69-owner@example.com   Olive Owner (workspace admin; owns P)
--   a3100690…02 b69-editor@example.com  Eli Editor (Editor of P; Slack U0B69EDIT)
--   a3100690…03 b69-viewer@example.com  Vic Viewer (Viewer of P; Slack U0B69VIEW)
--   a3100690…04 b69-other@example.com   Ora Other (Editor of P; not linked)

\set ON_ERROR_STOP 1

create temporary table b69_ids (name text primary key, id uuid) on commit preserve rows;
grant all on b69_ids to authenticated, anon, service_role;

insert into public.allowed_emails (email, note) values
  ('b69-owner@example.com', 'batch 47 slack dm'),
  ('b69-editor@example.com', 'batch 47 slack dm'),
  ('b69-viewer@example.com', 'batch 47 slack dm'),
  ('b69-other@example.com', 'batch 47 slack dm');
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('a3100690-0000-4000-8000-000000000001', 'b69-owner@example.com', now(), '{"full_name":"Olive Owner"}'),
  ('a3100690-0000-4000-8000-000000000002', 'b69-editor@example.com', now(), '{"full_name":"Eli Editor"}'),
  ('a3100690-0000-4000-8000-000000000003', 'b69-viewer@example.com', now(), '{"full_name":"Vic Viewer"}'),
  ('a3100690-0000-4000-8000-000000000004', 'b69-other@example.com', now(), '{"full_name":"Ora Other"}');
select public.seed_workspace_admin('b69-owner@example.com');

-- ---------------------------------------------------------------------------------------------
-- Shape
-- ---------------------------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array['slack_dm_outbox', 'slack_inbound_events'] loop
    assert (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass), t || ': RLS on';
    assert not has_table_privilege('anon', 'public.' || t, 'select'), t || ': nothing for anon';
    assert not has_table_privilege('authenticated', 'public.' || t, 'select')
      and not has_table_privilege('authenticated', 'public.' || t, 'insert')
      and not has_table_privilege('authenticated', 'public.' || t, 'update')
      and not has_table_privilege('authenticated', 'public.' || t, 'truncate'), t || ': no client access at all';
  end loop;
  foreach t in array array['claim_slack_dms(integer)', 'complete_slack_dm(uuid, text, text, text[], text)',
                           'create_task_from_slack(text, text, text, text, text, text)',
                           'record_slack_thread_reply(text, text, text, text, text, text, text)'] loop
    assert (select prosecdef from pg_proc where oid = ('public.' || t)::regprocedure), t || ' is a definer';
    assert has_function_privilege('service_role', 'public.' || t, 'execute'), t || ': the service role calls it';
    assert not has_function_privilege('authenticated', 'public.' || t, 'execute')
      and not has_function_privilege('anon', 'public.' || t, 'execute'), t || ': no client calls it';
  end loop;
  foreach t in array array['queue_notification_slack(public.inbox_items)', 'slack_dm_block_reason(public.slack_dm_outbox)',
                           'slack_inbound_person(text, text)', 'slack_text_mentions(uuid, text)'] loop
    assert not has_function_privilege('authenticated', 'public.' || t, 'execute')
      and not has_function_privilege('anon', 'public.' || t, 'execute'), t || ' is internal';
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Setup: Slack connected (bot U0B69BOT), P with a channel, links for Eli and Vic
-- ---------------------------------------------------------------------------------------------

set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  p uuid;
  s uuid;
  t uuid;
begin
  perform public.manage_slack_workspace('connect', jsonb_build_object(
    'token', 'xoxb-6969-6969-abcdefghijklmnop', 'team_id', 'T0B69TEAM', 'team_name', 'Autumn Lake',
    'bot_user_id', 'U0B69BOT',
    'channels', jsonb_build_array(jsonb_build_object('id', 'C0B69CHAN', 'name', 'b69-launch'))));
  insert into public.projects (workspace_id, name) values ('00000000-0000-4000-8000-000000000001', 'B69 P') returning id into p;
  perform public.add_project_member(p, 'b69-editor@example.com', 'editor');
  perform public.add_project_member(p, 'b69-viewer@example.com', 'viewer');
  perform public.add_project_member(p, 'b69-other@example.com', 'editor');
  insert into public.sections (project_id, name, sort_order) values (p, 'Intake', 1024) returning id into s;
  perform public.set_project_slack_channel(p, jsonb_build_object('destination_id',
    (select (d ->> 'id')::uuid from jsonb_array_elements(public.slack_settings() -> 'destinations') d where d ->> 'name' = 'b69-launch')),
    null, null);
  t := public.create_task(p, s, 'B69 thread task');
  insert into b69_ids values ('p', p), ('s', s), ('t', t);
end $$;

reset role;
insert into public.slack_user_links (workspace_id, profile_id, slack_team_id, slack_user_id, slack_display_name) values
  ('00000000-0000-4000-8000-000000000001', 'a3100690-0000-4000-8000-000000000002', 'T0B69TEAM', 'U0B69EDIT', 'eli'),
  ('00000000-0000-4000-8000-000000000001', 'a3100690-0000-4000-8000-000000000003', 'T0B69TEAM', 'U0B69VIEW', 'vic');
insert into public.slack_task_threads (thread_key, task_id, project_id, slack_channel_id, thread_ts)
select (select id from b69_ids where name = 't')::text || ':C0B69CHAN', (select id from b69_ids where name = 't'),
  (select id from b69_ids where name = 'p'), 'C0B69CHAN', '1700000000.000100';

-- ---------------------------------------------------------------------------------------------
-- DMs: queued for linked people who want them, not for muted / unlinked / switched off
-- ---------------------------------------------------------------------------------------------

set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  p uuid := (select id from b69_ids where name = 'p');
  s uuid := (select id from b69_ids where name = 's');
  a uuid;
  b uuid;
begin
  a := public.create_task(p, s, 'B69 assigned to Eli');
  update public.tasks set assignee_id = 'a3100690-0000-4000-8000-000000000002' where id = a;
  b := public.create_task(p, s, 'B69 assigned to Ora');
  update public.tasks set assignee_id = 'a3100690-0000-4000-8000-000000000004' where id = b;
  insert into b69_ids values ('a', a), ('b', b);
end $$;

reset role;
do $$
declare
  r public.slack_dm_outbox;
begin
  select * into r from public.slack_dm_outbox where task_id = (select id from b69_ids where name = 'a');
  assert r.id is not null and r.profile_id = 'a3100690-0000-4000-8000-000000000002' and r.category = 'assigned'
    and r.status = 'pending', 'Eli (linked, Slack on by default for assignments) gets a DM';
  assert r.payload ->> 'title' = 'B69 assigned to Eli' and r.payload ->> 'path' like '/projects/%?task=%',
    format('the DM names the task and links it, got %s', r.payload);
  assert r.payload::text not like '%xox%', 'never a token on the row';
  assert not exists (select 1 from public.slack_dm_outbox where task_id = (select id from b69_ids where name = 'b')),
    'Ora isn''t linked: no DM';
  insert into b69_ids values ('dm1', r.id);
end $$;

-- Switching the Slack column off, or muting the project, stops new DMs.
set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000002', false) is not null as ok \gset
select public.set_notification_setting('assigned', 'slack', false) is null as ok \gset
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  c uuid := public.create_task((select id from b69_ids where name = 'p'), (select id from b69_ids where name = 's'), 'B69 off');
begin
  update public.tasks set assignee_id = 'a3100690-0000-4000-8000-000000000002' where id = c;
  insert into b69_ids values ('c', c);
end $$;
reset role;
do $$
begin
  assert not exists (select 1 from public.slack_dm_outbox where task_id = (select id from b69_ids where name = 'c')),
    'Slack switched off for assignments: no DM';
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000002', false) is not null as ok \gset
select public.set_notification_setting('assigned', 'slack', true) is null as ok \gset
select public.mute_notifications('project', null, (select id from b69_ids where name = 'p'), 'settings') is not null as ok \gset
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  d uuid := public.create_task((select id from b69_ids where name = 'p'), (select id from b69_ids where name = 's'), 'B69 muted');
begin
  update public.tasks set assignee_id = 'a3100690-0000-4000-8000-000000000002' where id = d;
  insert into b69_ids values ('d', d);
end $$;
reset role;
do $$
begin
  assert not exists (select 1 from public.slack_dm_outbox where task_id = (select id from b69_ids where name = 'd')),
    'a muted project: no DM';
end $$;

-- ---------------------------------------------------------------------------------------------
-- Claim and complete (service role): the send-time check, gone accounts, missing scopes
-- ---------------------------------------------------------------------------------------------

set role service_role;
do $$
declare
  claimed jsonb[];
  first jsonb;
begin
  -- The project is muted now: the earlier DM is refused at send time.
  claimed := array(select public.claim_slack_dms(10));
  assert coalesce(array_length(claimed, 1), 0) = 0, format('a muted DM isn''t handed out, got %s', claimed);
  assert (select status = 'failed' and failure_kind = 'blocked' and last_error = 'Not sent: turned off or muted'
          from public.slack_dm_outbox where id = (select id from b69_ids where name = 'dm1')), 'blocked with the reason';
end $$;

reset role;
update public.notification_mutes set deleted_at = now()
where profile_id = 'a3100690-0000-4000-8000-000000000002' and deleted_at is null;
insert into public.slack_dm_outbox (workspace_id, profile_id, category, task_id, payload) values
  ('00000000-0000-4000-8000-000000000001', 'a3100690-0000-4000-8000-000000000002', 'assigned',
   (select id from b69_ids where name = 'a'), '{"title": "again"}'),
  ('00000000-0000-4000-8000-000000000001', 'a3100690-0000-4000-8000-000000000003', 'assigned',
   (select id from b69_ids where name = 'a'), '{"title": "for vic"}');

set role service_role;
do $$
declare
  claimed jsonb[];
  eli jsonb;
  vic jsonb;
begin
  claimed := array(select public.claim_slack_dms(10));
  assert array_length(claimed, 1) = 2, format('two DMs handed out, got %s', claimed);
  select x into eli from unnest(claimed) x where x ->> 'slack_user_id' = 'U0B69EDIT';
  select x into vic from unnest(claimed) x where x ->> 'slack_user_id' = 'U0B69VIEW';
  assert eli is not null and vic is not null, 'each with the linked Slack member id';
  assert (eli ->> 'attempts')::int = 1, 'first try';
  assert public.complete_slack_dm((eli ->> 'id')::uuid, 'sent', null, null, '1700000001.000200') = 'sent', 'sent';
  assert public.complete_slack_dm((eli ->> 'id')::uuid, 'sent') = 'ignored', 'completing twice changes nothing';
  -- Vic's Slack account was deactivated.
  assert public.complete_slack_dm((vic ->> 'id')::uuid, 'gone', 'user_disabled') = 'failed', 'gone';
end $$;

reset role;
do $$
begin
  assert (select broken_reason from public.slack_user_links where profile_id = 'a3100690-0000-4000-8000-000000000003'
          and unlinked_at is null) = 'user_disabled', 'a gone account breaks the link (Reconnect in Settings)';
  assert (select slack_ts from public.slack_dm_outbox where profile_id = 'a3100690-0000-4000-8000-000000000002'
          and status = 'sent') = '1700000001.000200', 'the message ts is kept';
end $$;

-- missing_scope is recorded for the admin checklist; a retry backs off.
insert into public.slack_dm_outbox (workspace_id, profile_id, category, payload) values
  ('00000000-0000-4000-8000-000000000001', 'a3100690-0000-4000-8000-000000000002', 'mention', '{"title": "scope"}'),
  ('00000000-0000-4000-8000-000000000001', 'a3100690-0000-4000-8000-000000000002', 'mention', '{"title": "later"}');
set role service_role;
do $$
declare
  claimed jsonb[] := array(select public.claim_slack_dms(10));
begin
  assert array_length(claimed, 1) = 2, 'two more';
  assert public.complete_slack_dm((claimed[1] ->> 'id')::uuid, 'scope', 'missing_scope', array['im:write', 'bad scope!']) = 'failed', 'scope';
  assert public.complete_slack_dm((claimed[2] ->> 'id')::uuid, 'retry', 'ratelimited') = 'pending', 'retry later';
end $$;
reset role;
do $$
begin
  assert (select 'im:write' = any (missing_scopes) and not ('bad scope!' = any (missing_scopes))
          from public.slack_connections where team_id = 'T0B69TEAM'),
    'the needed scope is listed (junk is left out)';
  assert (select send_after > now() from public.slack_dm_outbox where payload ->> 'title' = 'later'), 'backs off';
end $$;

-- ---------------------------------------------------------------------------------------------
-- Inbound: thread replies become comments (once), as the linked person
-- ---------------------------------------------------------------------------------------------

set role service_role;
do $$
declare
  res jsonb;
  again jsonb;
  t uuid := (select id from b69_ids where name = 't');
begin
  res := public.record_slack_thread_reply('Ev0B69A001', 'T0B69TEAM', 'C0B69CHAN', '1700000000.000100',
    '1700000002.000300', 'U0B69EDIT', 'Looks good &amp; ready <@U0B69EDIT>');
  assert res ->> 'status' = 'posted' and (res ->> 'task_id')::uuid = t, format('posted, got %s', res);
  insert into b69_ids values ('reply', (res ->> 'comment_id')::uuid);
  again := public.record_slack_thread_reply('Ev0B69A001', 'T0B69TEAM', 'C0B69CHAN', '1700000000.000100',
    '1700000002.000300', 'U0B69EDIT', 'Looks good');
  assert again ->> 'status' = 'duplicate' and again ->> 'comment_id' = res ->> 'comment_id', 'a retried event: the same comment';
  again := public.record_slack_thread_reply('Ev0B69A002', 'T0B69TEAM', 'C0B69CHAN', '1700000000.000100',
    '1700000002.000300', 'U0B69EDIT', 'Looks good');
  assert again ->> 'status' = 'duplicate', 'the same message under another event id: the same comment';
  assert public.record_slack_thread_reply('Ev0B69A003', 'T0B69TEAM', 'C0B69CHAN', '1700000000.000100',
    '1700000003.000300', 'U0B69NOPE', 'who?') ->> 'status' = 'not_linked', 'unlinked people aren''t posted';
  assert public.record_slack_thread_reply('Ev0B69A004', 'T0B69TEAM', 'C0B69CHAN', '1700000000.000100',
    '1700000004.000300', 'U0B69BOT', 'echo') ->> 'status' = 'bot', 'the app''s own messages are ignored';
  assert public.record_slack_thread_reply('Ev0B69A005', 'T0B69TEAM', 'C0B69CHAN', '1700000099.000100',
    '1700000005.000300', 'U0B69EDIT', 'elsewhere') ->> 'status' = 'not_thread', 'only the app''s task threads';
  assert public.record_slack_thread_reply('Ev0B69A006', 'T0B69ELSE', 'C0B69CHAN', '1700000000.000100',
    '1700000006.000300', 'U0B69EDIT', 'other team') ->> 'status' = 'not_connected', 'another Slack workspace';
  assert public.record_slack_thread_reply('bad id!', 'T0B69TEAM', 'C0B69CHAN', '1700000000.000100',
    '1700000007.000300', 'U0B69EDIT', 'x') ->> 'status' = 'invalid', 'bad input';
end $$;

reset role;
-- Vic's link is broken (above): fix it, then a Viewer can't comment.
update public.slack_user_links set broken_at = null, broken_reason = null
where profile_id = 'a3100690-0000-4000-8000-000000000003';
set role service_role;
do $$
begin
  assert public.record_slack_thread_reply('Ev0B69A008', 'T0B69TEAM', 'C0B69CHAN', '1700000000.000100',
    '1700000008.000300', 'U0B69VIEW', 'can I?') ->> 'status' = 'no_access', 'a Viewer can''t comment from Slack';
end $$;

reset role;
do $$
declare
  c public.comments;
begin
  select * into c from public.comments where id = (select id from b69_ids where name = 'reply');
  assert c.author_id = 'a3100690-0000-4000-8000-000000000002' and c.slack_channel_id = 'C0B69CHAN'
    and c.slack_message_ts = '1700000002.000300', 'a comment by Eli, from Slack';
  assert c.body = 'Looks good & ready @Eli Editor', format('Slack text cleaned up, got %s', c.body);
  -- Echo guard: nothing went back to the channel it came from.
  assert not exists (select 1 from public.integration_outbox o where o.slack_activity = 'comment'
    and o.payload ->> 'channel' = 'C0B69CHAN' and o.created_at >= c.created_at), 'not posted back to the same channel';
  assert (select last_event_at is not null from public.slack_connections where team_id = 'T0B69TEAM'), 'last event time';
end $$;

-- A comment typed in the app still posts to the channel.
set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000001', false) is not null as ok \gset
insert into public.comments (task_id, body) values ((select id from b69_ids where name = 't'), 'From the app');
reset role;
do $$
begin
  assert exists (select 1 from public.integration_outbox o where o.slack_activity = 'comment'
    and o.payload ->> 'channel' = 'C0B69CHAN' and o.payload::text like '%From the app%'), 'app comments still post';
end $$;

-- Clients can't fake a Slack comment.
set role authenticated;
do $$
begin
  insert into public.comments (task_id, body, slack_channel_id, slack_message_ts)
  values ((select id from b69_ids where name = 't'), 'fake', 'C0B69CHAN', '1700000009.000300');
  raise exception 'a client set the Slack columns';
exception when insufficient_privilege then null;
end $$;
reset role;

-- ---------------------------------------------------------------------------------------------
-- Inbound: "Create task in ALHC" (once per message and person)
-- ---------------------------------------------------------------------------------------------

set role service_role;
do $$
declare
  res jsonb;
  again jsonb;
begin
  res := public.create_task_from_slack('T0B69TEAM', 'U0B69EDIT', 'C0B69CHAN', '1700000010.000100',
    'Print the  banner', 'From Slack: https://example.slack.com/archives/C0B69CHAN/p1700000010000100');
  assert res ->> 'status' = 'created' and (res ->> 'project_id')::uuid = (select id from b69_ids where name = 'p'),
    format('created in P, got %s', res);
  insert into b69_ids values ('made', (res ->> 'task_id')::uuid);
  again := public.create_task_from_slack('T0B69TEAM', 'U0B69EDIT', 'C0B69CHAN', '1700000010.000100', 'Print the banner', null);
  assert again ->> 'status' = 'duplicate' and again ->> 'task_id' = res ->> 'task_id', 'again: the same task';
  assert public.create_task_from_slack('T0B69TEAM', 'U0B69NOPE', 'C0B69CHAN', '1700000010.000100', 'x', null)
    ->> 'status' = 'not_linked', 'not linked';
  assert public.create_task_from_slack('T0B69TEAM', 'U0B69VIEW', 'C0B69CHAN', '1700000010.000100', 'x', null)
    ->> 'status' = 'no_access', 'a Viewer can''t add tasks';
  assert public.create_task_from_slack('T0B69TEAM', 'U0B69EDIT', 'C0B69ZZZZ', '1700000010.000100', 'x', null)
    ->> 'status' = 'no_channel', 'a channel no project uses';
end $$;

reset role;
do $$
declare
  t public.tasks;
begin
  select * into t from public.tasks where id = (select id from b69_ids where name = 'made');
  assert t.title = 'Print the banner' and t.created_by = 'a3100690-0000-4000-8000-000000000002'
    and t.home_project_id = (select id from b69_ids where name = 'p'), 'made by Eli in P';
  assert (select count(*) from public.tasks where title = 'Print the banner') = 1, 'only one task';
  assert (select section_id from public.task_projects where task_id = t.id and deleted_at is null)
    = (select id from b69_ids where name = 's'), 'in the first section';
  assert exists (select 1 from public.task_stories where task_id = t.id and kind = 'created' and data ->> 'via' = 'slack'),
    'the activity says it came from Slack';
end $$;


-- ---------------------------------------------------------------------------------------------
-- Review F10 / F17: message and status update DMs carry their project, so the send-time check applies
-- project mutes and project access; approver_added DMs check the person is still an approver.
-- ---------------------------------------------------------------------------------------------

set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000002', false) is not null as ok \gset
select public.set_notification_setting('status_update', 'slack', true) is null as ok \gset
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  q uuid;
begin
  insert into public.projects (workspace_id, name) values ('00000000-0000-4000-8000-000000000001', 'B69 Q') returning id into q;
  perform public.add_project_member(q, 'b69-editor@example.com', 'editor');
  insert into b69_ids values ('q', q);
  perform public.set_project_status((select id from b69_ids where name = 'p'), 'at_risk', 'B69 behind on print');
  perform public.set_project_status(q, 'off_track', 'B69 Q stalled');
end $$;

reset role;
do $$
declare
  r public.slack_dm_outbox;
begin
  select * into r from public.slack_dm_outbox
  where profile_id = 'a3100690-0000-4000-8000-000000000002' and category = 'status_update'
    and project_id = (select id from b69_ids where name = 'p');
  assert r.id is not null and r.task_id is null and r.status = 'pending',
    'a status update DM is queued with its project (not with project and task both empty)';
  insert into b69_ids values ('su_p', r.id);
  select * into r from public.slack_dm_outbox
  where profile_id = 'a3100690-0000-4000-8000-000000000002' and category = 'status_update'
    and project_id = (select id from b69_ids where name = 'q');
  assert r.id is not null, 'and the one about Q';
  insert into b69_ids values ('su_q', r.id);
end $$;

-- Eli mutes P and leaves Q while the DMs wait: neither goes out.
set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000002', false) is not null as ok \gset
select public.mute_notifications('project', null, (select id from b69_ids where name = 'p'), 'settings') is not null as ok \gset
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000001', false) is not null as ok \gset
select public.remove_project_member((select id from b69_ids where name = 'q'), 'a3100690-0000-4000-8000-000000000002') is null as ok \gset
reset role;

set role service_role;
do $$
declare
  claimed jsonb[] := array(select public.claim_slack_dms(25));
begin
  assert not exists (select 1 from unnest(claimed) x where x ->> 'id' in (
      (select id::text from b69_ids where name = 'su_p'), (select id::text from b69_ids where name = 'su_q'))),
    format('neither is handed out, got %s', claimed);
end $$;
reset role;
do $$
begin
  assert (select status = 'failed' and last_error = 'Not sent: turned off or muted'
          from public.slack_dm_outbox where id = (select id from b69_ids where name = 'su_p')),
    'a muted project stops its status update DM at send time';
  assert (select status = 'failed' and last_error = 'Not sent: they can no longer open this project'
          from public.slack_dm_outbox where id = (select id from b69_ids where name = 'su_q')),
    'losing the project stops its status update DM at send time';
end $$;
update public.notification_mutes set deleted_at = now()
where profile_id = 'a3100690-0000-4000-8000-000000000002' and deleted_at is null;

-- Eli was never an approver of A: an approver_added DM about it isn't sent.
insert into public.slack_dm_outbox (workspace_id, profile_id, category, task_id, payload) values
  ('00000000-0000-4000-8000-000000000001', 'a3100690-0000-4000-8000-000000000002', 'approval_request',
   (select id from b69_ids where name = 'a'), '{"title": "B69 approve", "event": "approver_added"}');
set role service_role;
do $$
declare
  claimed jsonb[] := array(select public.claim_slack_dms(25));
begin
  assert not exists (select 1 from unnest(claimed) x where x -> 'payload' ->> 'event' = 'approver_added'),
    format('not handed out, got %s', claimed);
end $$;
reset role;
do $$
begin
  assert (select status = 'failed' and last_error = 'Not sent: no longer an approver of this task'
          from public.slack_dm_outbox where payload ->> 'event' = 'approver_added'),
    'an approver_added DM checks the person still approves';
end $$;

-- ---------------------------------------------------------------------------------------------
-- Review: with the Inbox switch off the Inbox row is never stored, so the DM keeps its own targets
-- (message / team message / status update) and the send-time check still applies project access.
-- ---------------------------------------------------------------------------------------------

set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000002', false) is not null as ok \gset
select public.set_notification_setting('message', 'inbox', false) is null as ok \gset
select public.set_notification_setting('message', 'slack', true) is null as ok \gset
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  r uuid;
begin
  insert into public.projects (workspace_id, name) values ('00000000-0000-4000-8000-000000000001', 'B69 R') returning id into r;
  perform public.add_project_member(r, 'b69-editor@example.com', 'editor');
  insert into b69_ids values ('r', r);
end $$;
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000002', false) is not null as ok \gset
insert into public.project_messages (project_id, title, body)
  values ((select id from b69_ids where name = 'r'), 'B69 R thread', 'Kickoff notes');
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000001', false) is not null as ok \gset
insert into public.project_messages (project_id, thread_id, body)
select m.project_id, m.id, 'B69 R reply' from public.project_messages m where m.title = 'B69 R thread';
reset role;

do $$
declare
  r public.slack_dm_outbox;
  msg uuid := (select id from public.project_messages where body = 'B69 R reply');
begin
  assert not exists (select 1 from public.inbox_items
                     where recipient_id = 'a3100690-0000-4000-8000-000000000002' and message_id = msg),
    'the Inbox switch is off: no Inbox row';
  select * into r from public.slack_dm_outbox
  where profile_id = 'a3100690-0000-4000-8000-000000000002' and message_id = msg;
  assert r.id is not null and r.status = 'pending' and r.project_id = (select id from b69_ids where name = 'r'),
    'the DM is queued with its message and project';
  assert not exists (select 1 from public.inbox_items i where i.id = r.inbox_item_id), 'its Inbox row was never stored';
  insert into b69_ids values ('msg_dm', r.id);
end $$;

-- Eli is taken off R while the DM waits: it doesn't go out.
set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100690-0000-4000-8000-000000000001', false) is not null as ok \gset
select public.remove_project_member((select id from b69_ids where name = 'r'), 'a3100690-0000-4000-8000-000000000002') is null as ok \gset
reset role;
set role service_role;
do $$
declare
  claimed jsonb[] := array(select public.claim_slack_dms(25));
begin
  assert not exists (select 1 from unnest(claimed) x where x ->> 'id' = (select id::text from b69_ids where name = 'msg_dm')),
    format('the message DM is not handed out, got %s', claimed);
end $$;
reset role;
do $$
begin
  assert (select status = 'failed' and last_error = 'Not sent: the message was removed or can no longer be opened'
          from public.slack_dm_outbox where id = (select id from b69_ids where name = 'msg_dm')),
    format('losing the project stops a message DM even without an Inbox row, got %s',
      (select row(status, last_error) from public.slack_dm_outbox where id = (select id from b69_ids where name = 'msg_dm')));
end $$;

-- A team message DM is checked against the team as that person (Eli wants message DMs but isn't on the team).
reset role;
do $$
declare
  team uuid;
  tm uuid;
  dm uuid;
  reason text;
begin
  insert into public.teams (workspace_id, name, created_by)
    values ('00000000-0000-4000-8000-000000000001', 'B69 Team', 'a3100690-0000-4000-8000-000000000001') returning id into team;
  insert into public.team_messages (team_id, title, body, author_id)
    values (team, 'B69 team thread', 'Hello team', 'a3100690-0000-4000-8000-000000000001') returning id into tm;
  insert into public.slack_dm_outbox (workspace_id, profile_id, category, team_message_id, payload)
    values ('00000000-0000-4000-8000-000000000001', 'a3100690-0000-4000-8000-000000000002', 'message', tm,
            '{"title": "B69 team thread"}') returning id into dm;
  select public.slack_dm_block_reason(o) into reason from public.slack_dm_outbox o where o.id = dm;
  assert reason = 'Not sent: the message was removed or can no longer be opened',
    format('someone who can''t view the team gets no team message DM, got %s', reason);
  update public.slack_dm_outbox set status = 'cancelled' where id = dm;
end $$;

select 'dec3 batch47 slack dm smoke: all assertions passed' as result;

-- Merge follow-up: the delivery kick looks at due Slack DMs too.
do $$
begin
  assert position('public.slack_dm_outbox' in pg_get_functiondef('public.alhc_kick_delivery()'::regprocedure)) > 0,
    'the delivery kick wakes the app for a due Slack DM';
  assert not has_function_privilege('authenticated', 'public.alhc_kick_delivery()', 'execute'), 'kick stays internal';
end $$;

-- Review round 3 (Codex F5): a task reminder's DM reads "Reminder:" (its Inbox item carries data.task_reminder).
do $$
declare
  t uuid := (select id from b69_ids where name = 'a');
  r public.slack_dm_outbox;
begin
  insert into public.inbox_items (recipient_id, kind, task_id, data)
  values ('a3100690-0000-4000-8000-000000000002', 'rule', t,
          jsonb_build_object('task_reminder', true, 'message', 'B69 reminder'));
  select * into r from public.slack_dm_outbox
   where profile_id = 'a3100690-0000-4000-8000-000000000002' and category = 'reminder'
   order by created_at desc limit 1;
  assert r.id is not null, 'a task reminder is DMed to a linked person (Slack on by default for reminders)';
  assert (r.payload ->> 'reminder')::boolean, format('the DM is flagged as a reminder, got %s', r.payload);
end $$;
