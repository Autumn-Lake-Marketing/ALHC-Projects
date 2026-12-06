-- Dec 3 batch 47, slice S8a (20261203080000_dec3_b47_slack_link_a.sql): personal Slack links.
--   slack_user_links / slack_link_requests have no client access; begin_slack_link / cancel_slack_link_request
--   are service role only; confirm_slack_link (wrong code counts, 5 tries, 15 minutes, hashed code),
--   unlink_slack, slack_link_allowed; slack_settings' 'me' and the admin setup facts; manage_slack_workspace
--   saving the token's scopes.
--   a3100660…01 b47s-admin@example.com  Ada Admin (workspace admin)
--   a3100660…02 b47s-lee@example.com    Lee Linker
--   a3100660…03 b47s-kim@example.com    Kim Other

\set ON_ERROR_STOP 1

insert into public.allowed_emails (email, note) values
  ('b47s-admin@example.com', 'batch 47 slack'),
  ('b47s-lee@example.com', 'batch 47 slack'),
  ('b47s-kim@example.com', 'batch 47 slack');
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('a3100660-0000-4000-8000-000000000001', 'b47s-admin@example.com', now(), '{"full_name":"Ada Admin"}'),
  ('a3100660-0000-4000-8000-000000000002', 'b47s-lee@example.com', now(), '{"full_name":"Lee Linker"}'),
  ('a3100660-0000-4000-8000-000000000003', 'b47s-kim@example.com', now(), '{"full_name":"Kim Other"}');
select public.seed_workspace_admin('b47s-admin@example.com');

create temporary table b47s_ids (name text primary key, id uuid) on commit preserve rows;
grant all on b47s_ids to authenticated, anon, service_role;

-- ---------------------------------------------------------------------------------------------
-- Shape
-- ---------------------------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array['slack_user_links', 'slack_link_requests', 'slack_link_lookups'] loop
    assert (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass), t || ': RLS on';
    assert not has_table_privilege('anon', 'public.' || t, 'select'), t || ': nothing for anon';
    assert not has_table_privilege('authenticated', 'public.' || t, 'select')
      and not has_table_privilege('authenticated', 'public.' || t, 'insert')
      and not has_table_privilege('authenticated', 'public.' || t, 'update')
      and not has_table_privilege('authenticated', 'public.' || t, 'truncate'), t || ': no client access at all';
  end loop;
  foreach t in array array['confirm_slack_link(text)', 'unlink_slack()', 'slack_link_allowed()'] loop
    assert (select prosecdef from pg_proc where oid = ('public.' || t)::regprocedure), t || ' is a definer';
    assert has_function_privilege('authenticated', 'public.' || t, 'execute'), t || ': for the signed-in person';
    assert not has_function_privilege('anon', 'public.' || t, 'execute'), t || ': nothing for anon';
  end loop;
  foreach t in array array['begin_slack_link(uuid, text, text, text, text, text)', 'cancel_slack_link_request(uuid)',
                           'note_slack_link_lookup(uuid)'] loop
    assert not has_function_privilege('authenticated', 'public.' || t, 'execute')
      and not has_function_privilege('anon', 'public.' || t, 'execute')
      and has_function_privilege('service_role', 'public.' || t, 'execute'), t || ': service role only';
  end loop;
  assert not has_function_privilege('authenticated', 'public.slack_scope_list(jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.slack_scope_list(jsonb)', 'execute'), 'scope list: internal';
  assert public.slack_scope_list('["users:read.email", "chat:write", "chat:write", "<bad>", 7]'::jsonb)
    = array['chat:write', 'users:read.email'], 'scope list cleans and sorts';
  assert public.slack_scope_list('"chat:write"'::jsonb) is null, 'not an array = unknown';
end $$;

-- ---------------------------------------------------------------------------------------------
-- Not connected: nobody may start linking
-- ---------------------------------------------------------------------------------------------

update public.slack_connections set deleted_at = now() where deleted_at is null;

set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100660-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
begin
  assert not public.slack_link_allowed(), 'no Slack app connected: no linking';
  assert (public.slack_settings() -> 'me') = 'null'::jsonb, 'no link yet';
end $$;
reset role;

do $$
begin
  perform public.begin_slack_link('a3100660-0000-4000-8000-000000000002', 'T0ALHC66', 'U0LEE0001', 'Lee', 'b47s-lee@example.com', '123456');
  raise exception 'no code while Slack is disconnected';
exception when check_violation then null;
end $$;

-- The admin connects, with the scopes the app read from auth.test.
set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100660-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  s jsonb;
begin
  perform public.manage_slack_workspace('connect', jsonb_build_object(
    'token', 'xoxb-6666-7777-abcdefghijklmnop', 'team_id', 'T0ALHC66', 'team_name', 'Autumn Lake',
    'bot_user_id', 'U0BOT0001', 'scopes', jsonb_build_array('chat:write', 'channels:read', 'users:read'),
    'channels', '[]'::jsonb));
  s := public.slack_settings();
  assert s -> 'granted_scopes' = '["channels:read", "chat:write", "users:read"]'::jsonb, format('scopes saved, got %s', s -> 'granted_scopes');
  assert (s ->> 'linked_people')::int = 0, 'nobody linked yet';
  assert s::text not like '%xoxb%', 'never the token';
end $$;
reset role;

-- A refresh with more scopes clears the ones Slack had said were missing.
update public.slack_connections set missing_scopes = array['users:read.email', 'commands'] where deleted_at is null;
set role authenticated;
do $$
begin
  perform public.manage_slack_workspace('sync_channels', jsonb_build_object('channels', '[]'::jsonb,
    'scopes', jsonb_build_array('chat:write', 'channels:read', 'users:read', 'users:read.email')));
  assert public.slack_settings() -> 'missing_scopes' = '["commands"]'::jsonb, 'only commands still missing';
  -- A refresh without scopes (an older release) keeps them.
  perform public.manage_slack_workspace('sync_channels', jsonb_build_object('channels', '[]'::jsonb));
  assert jsonb_array_length(public.slack_settings() -> 'granted_scopes') = 4, 'kept';
end $$;

-- Members don't see the setup facts.
select set_config('request.jwt.claim.sub', 'a3100660-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
declare
  s jsonb := public.slack_settings();
begin
  assert public.slack_link_allowed(), 'connected: Lee may link';
  assert s -> 'granted_scopes' = 'null'::jsonb and s -> 'linked_people' = 'null'::jsonb
    and s -> 'missing_scopes' = 'null'::jsonb, 'setup facts are for workspace admins';
end $$;
reset role;

-- ---------------------------------------------------------------------------------------------
-- A code: wrong tries count, the right one links
-- ---------------------------------------------------------------------------------------------

do $$
declare
  r uuid;
  r2 uuid;
  req public.slack_link_requests;
begin
  -- Wrong team, bad code, bad member id.
  begin
    perform public.begin_slack_link('a3100660-0000-4000-8000-000000000002', 'TOTHERTEAM', 'U0LEE0001', 'Lee', null, '123456');
    raise exception 'another Slack workspace';
  exception when check_violation then null;
  end;
  begin
    perform public.begin_slack_link('a3100660-0000-4000-8000-000000000002', 'T0ALHC66', 'U0LEE0001', 'Lee', null, '12345');
    raise exception 'six digits';
  exception when check_violation then null;
  end;
  begin
    perform public.begin_slack_link('a3100660-0000-4000-8000-000000000002', 'T0ALHC66', 'C0CHANNEL', 'Lee', null, '123456');
    raise exception 'a member id';
  exception when check_violation then null;
  end;

  r := public.begin_slack_link('a3100660-0000-4000-8000-000000000002', 'T0ALHC66', 'U0LEE0001', 'Lee L', 'B47S-Lee@example.com ', '111111');
  select * into req from public.slack_link_requests where id = r;
  assert req.code_hash = encode(sha256(convert_to(r::text || ':111111', 'UTF8')), 'hex'), 'salted hash';
  assert req.code_hash <> '111111' and position('111111' in req.code_hash) = 0, 'never the code';
  assert req.email_used = 'b47s-lee@example.com', 'email cleaned';
  assert req.expires_at between now() + interval '14 minutes' and now() + interval '16 minutes', '15 minutes';
  -- A second code cancels the first.
  r2 := public.begin_slack_link('a3100660-0000-4000-8000-000000000002', 'T0ALHC66', 'U0LEE0001', 'Lee L', null, '654321');
  assert (select cancelled_at from public.slack_link_requests where id = r) is not null, 'the earlier code is cancelled';
  insert into b47s_ids values ('req', r2);
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100660-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
declare
  res jsonb;
begin
  begin
    perform public.confirm_slack_link('12ab56');
    raise exception 'digits only';
  exception when check_violation then null;
  end;
  res := public.confirm_slack_link('111111');
  assert res ->> 'status' = 'wrong_code' and (res ->> 'tries_left')::int = 4, format('the old code is no good, got %s', res);
  res := public.confirm_slack_link('000000');
  assert (res ->> 'tries_left')::int = 3, 'tries count down';
end $$;

-- Kim can't use Lee's code.
select set_config('request.jwt.claim.sub', 'a3100660-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
begin
  assert public.confirm_slack_link('654321') ->> 'status' = 'no_request', 'a code is only its person''s';
end $$;

select set_config('request.jwt.claim.sub', 'a3100660-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
declare
  res jsonb;
  s jsonb;
begin
  res := public.confirm_slack_link('654321');
  assert res ->> 'status' = 'linked' and res ->> 'slack_user_id' = 'U0LEE0001' and res ->> 'display_name' = 'Lee L',
    format('linked, got %s', res);
  assert public.confirm_slack_link('654321') ->> 'status' = 'no_request', 'a code works once';
  s := public.slack_settings() -> 'me';
  assert s ->> 'slack_user_id' = 'U0LEE0001' and s -> 'broken' = 'null'::jsonb, format('my link, got %s', s);
end $$;

-- Kim sees nothing of Lee's link.
select set_config('request.jwt.claim.sub', 'a3100660-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
begin
  assert public.slack_settings() -> 'me' = 'null'::jsonb, 'only my own link';
end $$;
select set_config('request.jwt.claim.sub', 'a3100660-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
begin
  assert (public.slack_settings() ->> 'linked_people')::int = 1, 'admins see the count';
end $$;
reset role;

-- Someone else can't link the same Slack account.
do $$
begin
  perform public.begin_slack_link('a3100660-0000-4000-8000-000000000003', 'T0ALHC66', 'U0LEE0001', 'Lee', null, '222222');
  raise exception 'one person per Slack account';
exception when check_violation then null;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Five wrong tries, expiry, the hourly limit
-- ---------------------------------------------------------------------------------------------

do $$
begin
  perform public.begin_slack_link('a3100660-0000-4000-8000-000000000003', 'T0ALHC66', 'U0KIM0001', 'Kim', null, '333333');
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100660-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
declare
  res jsonb;
begin
  for i in 1 .. 4 loop
    res := public.confirm_slack_link('999999');
    assert res ->> 'status' = 'wrong_code', format('try %s, got %s', i, res);
  end loop;
  assert public.confirm_slack_link('999999') ->> 'status' = 'too_many', 'the fifth wrong try uses it up';
  assert public.confirm_slack_link('333333') ->> 'status' = 'too_many', 'even the right code is refused then';
end $$;
reset role;

do $$
declare
  r uuid;
begin
  r := public.begin_slack_link('a3100660-0000-4000-8000-000000000003', 'T0ALHC66', 'U0KIM0001', 'Kim', null, '444444');
  update public.slack_link_requests set expires_at = now() - interval '1 minute' where id = r;
end $$;
set role authenticated;
do $$
begin
  assert public.confirm_slack_link('444444') ->> 'status' = 'expired', 'an expired code';
end $$;
reset role;

do $$
begin
  -- Kim has asked for 2 codes this hour; three more are fine, a sixth isn't.
  perform public.begin_slack_link('a3100660-0000-4000-8000-000000000003', 'T0ALHC66', 'U0KIM0001', 'Kim', null, '555555');
  perform public.begin_slack_link('a3100660-0000-4000-8000-000000000003', 'T0ALHC66', 'U0KIM0001', 'Kim', null, '555556');
  perform public.begin_slack_link('a3100660-0000-4000-8000-000000000003', 'T0ALHC66', 'U0KIM0001', 'Kim', null, '555557');
  begin
    perform public.begin_slack_link('a3100660-0000-4000-8000-000000000003', 'T0ALHC66', 'U0KIM0001', 'Kim', null, '555558');
    raise exception '5 codes an hour';
  exception when check_violation then null;
  end;
  assert public.cancel_slack_link_request((select id from public.slack_link_requests
    where profile_id = 'a3100660-0000-4000-8000-000000000003' and used_at is null and cancelled_at is null)), 'cancelled';
end $$;

-- Review F21: email look-ups in Slack are counted per person before Slack is asked (10 an hour).
do $$
begin
  for i in 1 .. 10 loop
    perform public.note_slack_link_lookup('a3100660-0000-4000-8000-000000000003');
  end loop;
  begin
    perform public.note_slack_link_lookup('a3100660-0000-4000-8000-000000000003');
    raise exception '10 look-ups an hour';
  exception when check_violation then null;
  end;
  assert (select count(*) from public.slack_link_lookups where profile_id = 'a3100660-0000-4000-8000-000000000003') = 10,
    'the refused one isn''t counted';
  -- Someone else has their own count.
  perform public.note_slack_link_lookup('a3100660-0000-4000-8000-000000000002');
  begin
    perform public.note_slack_link_lookup('00000000-0000-4000-8000-0000000000ff');
    raise exception 'only people in the workspace';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Another Slack workspace, broken, unlink
-- ---------------------------------------------------------------------------------------------

-- The admin connects the app to a different Slack workspace: Lee's link reads as broken.
update public.slack_connections set team_id = 'T0SOMEELSE' where deleted_at is null;
set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100660-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
begin
  assert public.slack_settings() -> 'me' ->> 'broken' = 'other_workspace', 'linked to another Slack workspace';
end $$;
reset role;
update public.slack_connections set team_id = 'T0ALHC66', broken_reason = null where deleted_at is null;
update public.slack_user_links set broken_at = now(), broken_reason = 'user_disabled'
where profile_id = 'a3100660-0000-4000-8000-000000000002' and unlinked_at is null;
set role authenticated;
do $$
begin
  assert public.slack_settings() -> 'me' ->> 'broken' = 'user_disabled', 'Slack said they''re gone';
  assert public.unlink_slack(), 'unlinked';
  assert not public.unlink_slack(), 'nothing left to unlink';
  assert public.slack_settings() -> 'me' = 'null'::jsonb, 'no link';
end $$;
reset role;

do $$
begin
  assert (select count(*) from public.slack_user_links where profile_id = 'a3100660-0000-4000-8000-000000000002') = 1
    and (select unlinked_at from public.slack_user_links where profile_id = 'a3100660-0000-4000-8000-000000000002') is not null,
    'the link is kept as history';
  -- Linking again works (a new row).
  perform public.begin_slack_link('a3100660-0000-4000-8000-000000000002', 'T0ALHC66', 'U0LEE0001', 'Lee', null, '777777');
end $$;
set role authenticated;
do $$
begin
  assert public.confirm_slack_link('777777') ->> 'status' = 'linked', 'linked again';
end $$;
reset role;

-- A disconnected workspace: a pending code no longer links.
do $$
begin
  perform public.begin_slack_link('a3100660-0000-4000-8000-000000000002', 'T0ALHC66', 'U0LEE0002', 'Lee 2', null, '888888');
end $$;
update public.slack_connections set deleted_at = now() where deleted_at is null;
set role authenticated;
do $$
begin
  assert public.confirm_slack_link('888888') ->> 'status' = 'not_connected', 'Slack disconnected meanwhile';
end $$;

-- Signed out.
select set_config('request.jwt.claim.sub', '', false) is not null as ok \gset
do $$
begin
  perform public.confirm_slack_link('123456');
  raise exception 'signed out';
exception when insufficient_privilege then null;
end $$;
reset role;

select 'zz67_dec3_b47_slack_link_smoke: ok';
