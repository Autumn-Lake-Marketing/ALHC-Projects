-- Dec 3 batch 47, slice S8a (Avi's note 15, the linking half): anyone in the workspace connects their own
-- Slack account once a workspace admin has connected the workspace's Slack app. Additive only: new tables,
-- new columns, new functions, and asserted patches of slack_settings / manage_slack_workspace. Nothing is
-- removed and there is no tail.
--
--   1. slack_connections gains what the Admin console's "Slack setup" checklist reads: the scopes Slack
--      reported for the bot token (auth.test's x-oauth-scopes, saved at connect / Refresh channels), the
--      scopes a later Slack call said were missing, when the connection broke and why, and when the last
--      event from Slack arrived (the inbound routes of batch 47's second wave write those three).
--   2. slack_user_links: one live link per person per workspace (who they are in Slack). No client access;
--      slack_settings() tells the person their own link.
--   3. slack_link_requests: a 6-digit one-time code the app sent the person in a Slack DM. Stored only as a
--      salted sha256 hash, valid 15 minutes, 5 tries, 5 codes an hour per person. No client access.
--   4. begin_slack_link / cancel_slack_link_request (service role: the app's server action, after it found
--      the person in Slack with the bot token), confirm_slack_link / unlink_slack / slack_link_allowed
--      (the signed-in person).
-- The delivery of notification DMs and everything coming back from Slack are the second wave's.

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

-- 1. The connection's setup facts --------------------------------------------------------------------------

alter table public.slack_connections
  add column if not exists granted_scopes text[],
  add column if not exists missing_scopes text[],
  add column if not exists broken_at timestamptz,
  add column if not exists broken_reason text,
  add column if not exists last_event_at timestamptz;

alter table public.slack_connections
  add constraint slack_connections_broken_reason_check check (broken_reason is null or char_length(broken_reason) <= 200);

comment on column public.slack_connections.granted_scopes is
  'Dec 3 batch 47: the bot token''s scopes as Slack reported them (auth.test''s x-oauth-scopes header) when the '
  'workspace was connected or its channels refreshed; null = not known (connected by an older release).';
comment on column public.slack_connections.missing_scopes is
  'Dec 3 batch 47: scopes a Slack call said the app still needs (Slack''s "needed"); cleared when a refresh '
  'shows them granted.';
comment on column public.slack_connections.last_event_at is
  'Dec 3 batch 47: when the last signed event from Slack arrived (written by the inbound routes).';

-- A clean list of scope names from a JSON array (Slack's own names: letters, digits, : . _ -). Not an array
-- = null (nothing known).
create or replace function public.slack_scope_list(scopes jsonb)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(scopes) = 'array' then coalesce((
    select array_agg(distinct s order by s)
    from jsonb_array_elements_text(scopes) s
    where s ~ '^[a-z][a-z0-9:._-]{0,59}$'
  ), '{}'::text[]) end;
$$;

revoke all on function public.slack_scope_list(jsonb) from public, anon, authenticated;
select public.alhc_revoke_anon_execute(array['slack_scope_list(jsonb)']);

-- 2. Personal links ----------------------------------------------------------------------------------------

create table if not exists public.slack_user_links (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  profile_id uuid not null references public.profiles (id),
  slack_team_id text not null,
  slack_user_id text not null,
  slack_display_name text,
  email_used text,
  linked_at timestamptz not null default now(),
  broken_at timestamptz,
  broken_reason text,
  unlinked_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint slack_user_links_team_check check (slack_team_id ~ '^[A-Z0-9]{2,40}$'),
  constraint slack_user_links_user_check check (slack_user_id ~ '^[UW][A-Z0-9]{2,40}$'),
  constraint slack_user_links_name_check check (slack_display_name is null or char_length(slack_display_name) <= 200),
  constraint slack_user_links_email_check check (email_used is null or char_length(email_used) <= 320),
  constraint slack_user_links_broken_check check (broken_reason is null or char_length(broken_reason) <= 200)
);

-- One live link per person, and one person per Slack account, in a workspace.
create unique index if not exists slack_user_links_one_per_person on public.slack_user_links (workspace_id, profile_id)
  where unlinked_at is null;
create unique index if not exists slack_user_links_one_per_slack_user on public.slack_user_links (workspace_id, slack_team_id, slack_user_id)
  where unlinked_at is null;
create index if not exists slack_user_links_profile_idx on public.slack_user_links (profile_id);

alter table public.slack_user_links enable row level security;
revoke all on public.slack_user_links from anon, authenticated;
select public.alhc_revoke_anon_grants(array['slack_user_links']);
select public.alhc_revoke_client_truncate(array['slack_user_links']);

create trigger slack_user_links_set_updated_at
  before update on public.slack_user_links
  for each row execute function public.set_updated_at();

comment on table public.slack_user_links is
  'Dec 3 batch 47 (note 15): who a person is in the workspace''s Slack (their member id), proven by a one-time '
  'code the app sent them in a Slack DM. One live link per person and per Slack account; Unlink sets '
  'unlinked_at. No client access: slack_settings() returns the person''s own link.';

create table if not exists public.slack_link_requests (
  id uuid primary key,
  profile_id uuid not null references public.profiles (id),
  workspace_id uuid not null references public.workspaces (id),
  slack_team_id text not null,
  slack_user_id text not null,
  slack_display_name text,
  email_used text,
  -- hex sha256 of '<request id>:<code>' (the request id is the salt); the code itself is never stored.
  code_hash text not null,
  attempts integer not null default 0,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  used_at timestamptz,
  cancelled_at timestamptz,
  constraint slack_link_requests_hash_check check (code_hash ~ '^[0-9a-f]{64}$'),
  constraint slack_link_requests_attempts_check check (attempts between 0 and 5),
  constraint slack_link_requests_user_check check (slack_user_id ~ '^[UW][A-Z0-9]{2,40}$'),
  constraint slack_link_requests_team_check check (slack_team_id ~ '^[A-Z0-9]{2,40}$'),
  constraint slack_link_requests_name_check check (slack_display_name is null or char_length(slack_display_name) <= 200),
  constraint slack_link_requests_email_check check (email_used is null or char_length(email_used) <= 320)
);

create index if not exists slack_link_requests_profile_idx on public.slack_link_requests (profile_id, created_at);
create index if not exists slack_link_requests_workspace_idx on public.slack_link_requests (workspace_id);

alter table public.slack_link_requests enable row level security;
revoke all on public.slack_link_requests from anon, authenticated;
select public.alhc_revoke_anon_grants(array['slack_link_requests']);
select public.alhc_revoke_client_truncate(array['slack_link_requests']);

comment on table public.slack_link_requests is
  'Dec 3 batch 47 (note 15): a one-time code sent to someone''s Slack DM to link their account. Only the '
  'hash is kept; 15 minutes, 5 tries, 5 codes an hour per person. No client access at all.';

-- 3. Functions ---------------------------------------------------------------------------------------------

-- Whether the signed-in person may start linking: on the allowlist, and the workspace's Slack app connected.
create or replace function public.slack_link_allowed()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_allowlisted() and exists (
    select 1 from public.slack_connections c
    where c.workspace_id = public.default_workspace_id() and c.deleted_at is null and c.team_id is not null
  );
$$;

revoke all on function public.slack_link_allowed() from public, anon;
select public.alhc_revoke_anon_execute(array['slack_link_allowed()']);
grant execute on function public.slack_link_allowed() to authenticated;

-- A new code for a person (service role: the app found them in Slack with the bot token first, and DMs the
-- code right after). Cancels their earlier open codes. Answers the request's id.
create or replace function public.begin_slack_link(
  target_profile uuid,
  slack_team text,
  slack_user text,
  link_name text,
  link_email text,
  link_code text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  ws uuid := public.default_workspace_id();
  conn public.slack_connections;
  new_id uuid := gen_random_uuid();
  recent integer;
begin
  if target_profile is null or not public.profile_is_allowlisted(target_profile) then
    raise exception 'That person isn''t in the workspace' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(link_code, '') !~ '^[0-9]{6}$' then
    raise exception 'A link code is 6 digits' using errcode = 'check_violation';
  end if;
  if coalesce(slack_user, '') !~ '^[UW][A-Z0-9]{2,40}$' then
    raise exception 'That isn''t a Slack member id' using errcode = 'check_violation';
  end if;
  select * into conn from public.slack_connections c where c.workspace_id = ws and c.deleted_at is null;
  if not found or conn.team_id is null or conn.team_id is distinct from slack_team then
    raise exception 'Slack isn''t connected for this workspace' using errcode = 'check_violation';
  end if;
  if exists (
    select 1 from public.slack_user_links l
    where l.workspace_id = ws and l.slack_team_id = slack_team and l.slack_user_id = slack_user
      and l.unlinked_at is null and l.profile_id <> target_profile
  ) then
    raise exception 'That Slack account is already connected to someone else here' using errcode = 'check_violation';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('alhc.slack_link:' || target_profile::text, 0));
  select count(*) into recent from public.slack_link_requests r
  where r.profile_id = target_profile and r.created_at > now() - interval '1 hour';
  if recent >= 5 then
    raise exception 'Too many codes in the last hour. Try again later.' using errcode = 'check_violation';
  end if;

  update public.slack_link_requests set cancelled_at = now()
  where profile_id = target_profile and used_at is null and cancelled_at is null;

  insert into public.slack_link_requests (id, profile_id, workspace_id, slack_team_id, slack_user_id,
    slack_display_name, email_used, code_hash, expires_at)
  values (new_id, target_profile, ws, slack_team, slack_user,
    nullif(left(btrim(coalesce(link_name, '')), 200), ''), nullif(left(lower(btrim(coalesce(link_email, ''))), 320), ''),
    encode(sha256(convert_to(new_id::text || ':' || link_code, 'UTF8')), 'hex'), now() + interval '15 minutes');
  return new_id;
end;
$$;

revoke all on function public.begin_slack_link(uuid, text, text, text, text, text) from public, anon, authenticated;
select public.alhc_revoke_anon_execute(array['begin_slack_link(uuid, text, text, text, text, text)']);
grant execute on function public.begin_slack_link(uuid, text, text, text, text, text) to service_role;

-- Takes back a code the app couldn't deliver (service role).
create or replace function public.cancel_slack_link_request(request uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.slack_link_requests set cancelled_at = now()
  where id = request and used_at is null and cancelled_at is null;
  return found;
end;
$$;

revoke all on function public.cancel_slack_link_request(uuid) from public, anon, authenticated;
select public.alhc_revoke_anon_execute(array['cancel_slack_link_request(uuid)']);
grant execute on function public.cancel_slack_link_request(uuid) to service_role;

-- Each look-up of an email in Slack (users.lookupByEmail with the workspace's bot token) before a code is
-- sent, counted per person: without a limit, anyone could test which addresses have a Slack account, and
-- use up the workspace's look-up rate limit that real linking needs. No client access.
create table if not exists public.slack_link_lookups (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles (id),
  created_at timestamptz not null default now()
);

create index if not exists slack_link_lookups_profile_idx on public.slack_link_lookups (profile_id, created_at);

alter table public.slack_link_lookups enable row level security;
revoke all on public.slack_link_lookups from anon, authenticated;
select public.alhc_revoke_anon_grants(array['slack_link_lookups']);
select public.alhc_revoke_client_truncate(array['slack_link_lookups']);

comment on table public.slack_link_lookups is
  'Dec 3 batch 47 (review F21): one row per email look-up in Slack when someone starts linking (10 an hour '
  'per person, note_slack_link_lookup). No client access at all.';

-- Counts one look-up for a person (service role, before the app asks Slack). Refuses past 10 in an hour.
create or replace function public.note_slack_link_lookup(target_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  recent integer;
begin
  if target_profile is null or not public.profile_is_allowlisted(target_profile) then
    raise exception 'That person isn''t in the workspace' using errcode = 'insufficient_privilege';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('alhc.slack_link_lookup:' || target_profile::text, 0));
  select count(*) into recent from public.slack_link_lookups l
  where l.profile_id = target_profile and l.created_at > now() - interval '1 hour';
  if recent >= 10 then
    raise exception 'Too many tries in the last hour. Try again later.' using errcode = 'check_violation';
  end if;
  insert into public.slack_link_lookups (profile_id) values (target_profile);
end;
$$;

revoke all on function public.note_slack_link_lookup(uuid) from public, anon, authenticated;
select public.alhc_revoke_anon_execute(array['note_slack_link_lookup(uuid)']);
grant execute on function public.note_slack_link_lookup(uuid) to service_role;

-- The signed-in person types the code from Slack. Answers { status, ... } instead of raising for a wrong,
-- expired, or used-up code, so the counted try stays counted:
--   linked         { slack_user_id, display_name, linked_at }
--   wrong_code     { tries_left }
--   too_many       (5 wrong tries: send a new code)
--   expired        (more than 15 minutes old)
--   no_request     (no open code: send one)
--   not_connected  (the workspace's Slack app was disconnected or changed since)
--   taken          (someone else linked that Slack account meanwhile)
create or replace function public.confirm_slack_link(link_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  ws uuid := public.default_workspace_id();
  conn public.slack_connections;
  req public.slack_link_requests;
  made public.slack_user_links;
  tries integer;
begin
  if me is null or not public.is_allowlisted() then
    raise exception 'Sign in first' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(link_code, '') !~ '^[0-9]{6}$' then
    raise exception 'Enter the 6-digit code from Slack' using errcode = 'check_violation';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('alhc.slack_link:' || me::text, 0));
  select * into req from public.slack_link_requests r
  where r.profile_id = me and r.workspace_id = ws and r.used_at is null and r.cancelled_at is null
  order by r.created_at desc
  limit 1
  for update;
  if not found then
    return jsonb_build_object('status', 'no_request');
  end if;
  if req.expires_at <= now() then
    update public.slack_link_requests set cancelled_at = now() where id = req.id;
    return jsonb_build_object('status', 'expired');
  end if;
  if req.attempts >= 5 then
    return jsonb_build_object('status', 'too_many');
  end if;
  if encode(sha256(convert_to(req.id::text || ':' || link_code, 'UTF8')), 'hex') <> req.code_hash then
    update public.slack_link_requests set attempts = attempts + 1 where id = req.id returning attempts into tries;
    if tries >= 5 then
      return jsonb_build_object('status', 'too_many');
    end if;
    return jsonb_build_object('status', 'wrong_code', 'tries_left', 5 - tries);
  end if;

  select * into conn from public.slack_connections c where c.workspace_id = ws and c.deleted_at is null;
  if not found or conn.team_id is distinct from req.slack_team_id then
    update public.slack_link_requests set cancelled_at = now() where id = req.id;
    return jsonb_build_object('status', 'not_connected');
  end if;
  if exists (
    select 1 from public.slack_user_links l
    where l.workspace_id = ws and l.slack_team_id = req.slack_team_id and l.slack_user_id = req.slack_user_id
      and l.unlinked_at is null and l.profile_id <> me
  ) then
    update public.slack_link_requests set cancelled_at = now() where id = req.id;
    return jsonb_build_object('status', 'taken');
  end if;

  -- A new link replaces the person's earlier one (also one that broke, or one to the same account).
  update public.slack_user_links set unlinked_at = now()
  where workspace_id = ws and profile_id = me and unlinked_at is null;
  insert into public.slack_user_links (workspace_id, profile_id, slack_team_id, slack_user_id, slack_display_name, email_used)
  values (ws, me, req.slack_team_id, req.slack_user_id, req.slack_display_name, req.email_used)
  returning * into made;
  update public.slack_link_requests set used_at = now() where id = req.id;
  return jsonb_build_object('status', 'linked', 'slack_user_id', made.slack_user_id,
    'display_name', made.slack_display_name, 'linked_at', made.linked_at);
end;
$$;

revoke all on function public.confirm_slack_link(text) from public, anon;
select public.alhc_revoke_anon_execute(array['confirm_slack_link(text)']);
grant execute on function public.confirm_slack_link(text) to authenticated;

-- Unlink: the signed-in person's live link ends (and any code still open for them). Answers whether there
-- was one.
create or replace function public.unlink_slack()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  ws uuid := public.default_workspace_id();
  had boolean;
begin
  if me is null or not public.is_allowlisted() then
    raise exception 'Sign in first' using errcode = 'insufficient_privilege';
  end if;
  update public.slack_user_links set unlinked_at = now()
  where workspace_id = ws and profile_id = me and unlinked_at is null;
  had := found;
  update public.slack_link_requests set cancelled_at = now()
  where profile_id = me and used_at is null and cancelled_at is null;
  return had;
end;
$$;

revoke all on function public.unlink_slack() from public, anon;
select public.alhc_revoke_anon_execute(array['unlink_slack()']);
grant execute on function public.unlink_slack() to authenticated;

-- 4. Patches -----------------------------------------------------------------------------------------------

-- slack_settings: the person's own link ('me'; broken when Slack said they're gone, or when the workspace's
-- Slack app now belongs to another Slack workspace), and for workspace admins the setup facts.
select public.alhc_patch_function('public.slack_settings()'::regprocedure,
$p$    -- For workspace admins: how many projects still post through a webhook of their own.$p$,
$p$    -- Dec 3 batch 47: the signed-in person's own Slack link.
    'me', (
      select jsonb_build_object('slack_user_id', l.slack_user_id, 'display_name', l.slack_display_name,
        'linked_at', l.linked_at,
        'broken', coalesce(l.broken_reason,
          case when conn.workspace_id is not null and conn.team_id is distinct from l.slack_team_id then 'other_workspace' end))
      from public.slack_user_links l
      where l.workspace_id = ws and l.profile_id = auth.uid() and l.unlinked_at is null
    ),
    -- For workspace admins: the Slack setup checklist.
    'linked_people', case when public.is_workspace_admin(ws) then (
      select count(*) from public.slack_user_links l
      where l.workspace_id = ws and l.unlinked_at is null and l.broken_at is null and l.slack_team_id is not distinct from conn.team_id
    ) end,
    'granted_scopes', case when public.is_workspace_admin(ws) then to_jsonb(conn.granted_scopes) end,
    'missing_scopes', case when public.is_workspace_admin(ws) then to_jsonb(conn.missing_scopes) end,
    'last_event_at', case when public.is_workspace_admin(ws) then conn.last_event_at end,
    'connection_broken', case when public.is_workspace_admin(ws) then conn.broken_reason end,
    -- For workspace admins: how many projects still post through a webhook of their own.$p$);

-- manage_slack_workspace: connect and Refresh channels also save the scopes the app read from Slack
-- (payload.scopes, an array of names; a payload without it leaves them as they were on a refresh and
-- unknown on a connect). A connect clears what an earlier connection reported as broken or missing.
select public.alhc_patch_function('public.manage_slack_workspace(text, jsonb)'::regprocedure,
$p$        bot_user_id = excluded.bot_user_id, connected_by = excluded.connected_by, connected_at = now(),
        channels_refreshed_at = now(), deleted_at = null;$p$,
$p$        bot_user_id = excluded.bot_user_id, connected_by = excluded.connected_by, connected_at = now(),
        channels_refreshed_at = now(), deleted_at = null;
      update public.slack_connections set granted_scopes = public.slack_scope_list(payload -> 'scopes'),
        missing_scopes = null, broken_at = null, broken_reason = null
      where workspace_id = ws;$p$,
$p$      update public.slack_connections set channels_refreshed_at = now() where workspace_id = ws;$p$,
$p$      update public.slack_connections set channels_refreshed_at = now(),
        granted_scopes = case when jsonb_typeof(payload -> 'scopes') = 'array'
          then public.slack_scope_list(payload -> 'scopes') else granted_scopes end,
        missing_scopes = case when jsonb_typeof(payload -> 'scopes') = 'array'
          then nullif(array(select m from unnest(missing_scopes) m
            where not (m = any (public.slack_scope_list(payload -> 'scopes')))), '{}'::text[])
          else missing_scopes end
      where workspace_id = ws;$p$);
