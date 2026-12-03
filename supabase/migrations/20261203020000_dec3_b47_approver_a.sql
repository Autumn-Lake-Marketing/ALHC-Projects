-- Dec 3 batch 47 (slice S2, Avi's notes 5, 6b, 8): the team approver's one decision panel. Additive only: a new
-- table, a new client definer, and asserted patches of existing functions. Nothing is removed; no tail.
--
--   1. approval_round_pins: a team approver's comments on a round's files, as pins (a point on an image or a
--      PDF page, or a moment of a video) — the same shape as the outside reviewer's review_check_pins. They are
--      written only with a decision (submit_approval_review) and never change afterwards. Read with the task.
--   2. submit_approval_review(approval, decision, note, pins): the panel's one Submit. It saves the pins and
--      then decides through decide_approval, so every round rule (Any one / Everyone, sequential and parallel
--      orders, the outside reviewer, "When it's approved") stays exactly where it was.
--   3. (6b) Whoever sent a round for approval never decides on it: send_for_approval opens no request for the
--      sender (and refuses a round nobody else could approve), set_task_approvers opens none for them mid-round,
--      hand_off_approval can't hand it to them, and decide_approval refuses them. Their notes go in as ordinary
--      comments. Requests without a round (the older request_approval path) are unchanged.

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

-- 1. Team approvers' pins ---------------------------------------------------------------------------------

create table if not exists public.approval_round_pins (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.approval_rounds (id),
  request_id uuid not null references public.approval_requests (id),
  task_id uuid not null references public.tasks (id),
  attachment_id uuid not null references public.task_attachments (id),
  author_id uuid not null references public.profiles (id),
  number integer not null check (number between 1 and 200),
  page integer check (page is null or page between 1 and 5000),
  x double precision check (x is null or (x >= 0 and x <= 1)),
  y double precision check (y is null or (y >= 0 and y <= 1)),
  time_seconds double precision check (time_seconds is null or (time_seconds >= 0 and time_seconds <= 86400)),
  body text not null check (char_length(btrim(body)) between 1 and 1000),
  created_at timestamptz not null default now(),
  constraint approval_round_pins_xy_check check ((x is null) = (y is null)),
  constraint approval_round_pins_place_check check (x is not null or time_seconds is not null),
  constraint approval_round_pins_number_key unique (request_id, number)
);

comment on table public.approval_round_pins is
  'Dec 3 batch 47: a team approver''s comments on a round''s files, pinned to a point (image, PDF page) or a '
  'moment (video). Written only with the decision (submit_approval_review); read with the task (Viewer+).';

create index if not exists approval_round_pins_round_idx on public.approval_round_pins (round_id);
create index if not exists approval_round_pins_task_idx on public.approval_round_pins (task_id);
create index if not exists approval_round_pins_attachment_idx on public.approval_round_pins (attachment_id);
create index if not exists approval_round_pins_author_idx on public.approval_round_pins (author_id);

alter table public.approval_round_pins enable row level security;
revoke all on public.approval_round_pins from anon, authenticated;
select public.alhc_revoke_anon_grants(array['approval_round_pins']);
select public.alhc_revoke_client_truncate(array['approval_round_pins']);

-- Read with the task: the task's own active membership in a project the caller reads (the per-statement set),
-- else the task role (subtasks, private tasks). No insert or update policy: only the RPC writes.
create policy approval_round_pins_select_viewer on public.approval_round_pins
  for select to authenticated
  using (
    exists (
      select 1 from public.task_projects tp_rls
      where tp_rls.task_id = approval_round_pins.task_id
        and tp_rls.deleted_at is null
        and tp_rls.project_id = any ((select public.project_ids_with_role('viewer'))::uuid[])
    )
    or (select public.has_task_role(approval_round_pins.task_id, 'viewer'))
  );

grant select on public.approval_round_pins to authenticated;

-- 2. The decision panel's Submit ---------------------------------------------------------------------------

create or replace function public.submit_approval_review(
  target_approval uuid,
  decision text,
  decision_note text default null,
  pins jsonb default '[]'::jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.approval_requests;
  r public.approval_rounds;
  pin jsonb;
  n integer := 0;
  pin_file uuid;
  pin_body text;
  pin_page integer;
  pin_x double precision;
  pin_y double precision;
  pin_time double precision;
begin
  if not public.is_allowlisted() then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if decision not in ('approved', 'changes_requested', 'rejected') then
    raise exception 'Unknown decision' using errcode = 'check_violation';
  end if;
  -- The task's approval lock first (decide_approval takes it again: advisory locks are re-entrant).
  perform public.approval_task_lock((select q.task_id from public.approval_requests q where q.id = target_approval));
  select * into a from public.approval_requests where id = target_approval and deleted_at is null for update;
  if not found or a.approver_id is distinct from auth.uid() then
    raise exception 'Only the approver can decide this approval' using errcode = 'insufficient_privilege';
  end if;
  if a.round_id is null then
    raise exception 'This approval has no round to review' using errcode = 'check_violation';
  end if;
  select * into r from public.approval_rounds where id = a.round_id;
  if r.sent_by is not distinct from auth.uid() then
    raise exception 'You sent this for approval, so you can''t decide on it. Hand it off to someone else, or add a comment'
      using errcode = 'insufficient_privilege';
  end if;
  if a.status <> 'pending' or r.status <> 'pending' then
    raise exception 'This approval request is no longer open' using errcode = 'check_violation';
  end if;
  if pins is null or jsonb_typeof(pins) = 'null' then
    pins := '[]'::jsonb;
  end if;
  if jsonb_typeof(pins) <> 'array' then
    raise exception 'Pins must be a list' using errcode = 'check_violation';
  end if;
  if jsonb_array_length(pins) > 50 then
    raise exception 'A decision can have up to 50 pinned comments' using errcode = 'check_violation';
  end if;
  if jsonb_array_length(pins) > 0 and decision = 'rejected' then
    raise exception 'Reject with a note; pinned comments go with Approve or Request changes' using errcode = 'check_violation';
  end if;
  for pin in select value from jsonb_array_elements(pins) loop
    n := n + 1;
    if jsonb_typeof(pin) <> 'object' then
      raise exception 'Pin % isn''t valid', n using errcode = 'check_violation';
    end if;
    begin
      pin_file := (pin ->> 'attachment_id')::uuid;
      pin_page := (pin ->> 'page')::integer;
      pin_x := (pin ->> 'x')::double precision;
      pin_y := (pin ->> 'y')::double precision;
      pin_time := (pin ->> 'time_seconds')::double precision;
    exception when others then
      raise exception 'Pin % isn''t valid', n using errcode = 'check_violation';
    end;
    pin_body := btrim(coalesce(pin ->> 'body', ''));
    if pin_file is null or not (pin_file = any (r.attachment_ids)) or not exists (
      select 1 from public.task_attachments f where f.id = pin_file and f.task_id = a.task_id and f.deleted_at is null
    ) then
      raise exception 'Pin % isn''t on a file of this round', n using errcode = 'check_violation';
    end if;
    if char_length(pin_body) < 1 then
      raise exception 'Pin % has no comment yet', n using errcode = 'check_violation';
    end if;
    if char_length(pin_body) > 1000 then
      raise exception 'Pin % is longer than 1,000 characters', n using errcode = 'check_violation';
    end if;
    if (pin_x is null) <> (pin_y is null)
       or (pin_x is not null and (pin_x < 0 or pin_x > 1 or pin_y < 0 or pin_y > 1))
       or (pin_x is null and pin_time is null)
       or (pin_time is not null and (pin_time < 0 or pin_time > 86400))
       or (pin_page is not null and (pin_page < 1 or pin_page > 5000)) then
      raise exception 'Pin % isn''t on the file', n using errcode = 'check_violation';
    end if;
    insert into public.approval_round_pins (round_id, request_id, task_id, attachment_id, author_id, number, page, x, y, time_seconds, body)
    values (r.id, a.id, a.task_id, pin_file, auth.uid(), n, pin_page, pin_x, pin_y, pin_time, pin_body);
  end loop;
  -- Every round rule stays in decide_approval (and the triggers it sets off).
  perform public.decide_approval(target_approval, decision, decision_note);
end;
$$;

revoke all on function public.submit_approval_review(uuid, text, text, jsonb) from public, anon;
select public.alhc_revoke_anon_execute(array['submit_approval_review(uuid,text,text,jsonb)']);
grant execute on function public.submit_approval_review(uuid, text, text, jsonb) to authenticated;

-- 3. (6b) The round's sender never decides on it -----------------------------------------------------------

select public.alhc_patch_function(
  'public.decide_approval(uuid,text,text)'::regprocedure,
  $old$    if decision = 'changes_requested' and nullif(btrim(coalesce(decide_approval.decision_note, '')), '') is null then$old$,
  $new$    -- Dec 3 batch 47 (6b): whoever sent the round can't decide on it (their notes go in as comments).
    if exists (select 1 from public.approval_rounds sr where sr.id = a.round_id and sr.sent_by = auth.uid()) then
      raise exception 'You sent this for approval, so you can''t decide on it. Hand it off to someone else, or add a comment'
        using errcode = 'insufficient_privilege';
    end if;
    if decision = 'changes_requested' and nullif(btrim(coalesce(decide_approval.decision_note, '')), '') is null then$new$
);

select public.alhc_patch_function(
  'public.send_for_approval(uuid,text,uuid[],boolean,text,uuid)'::regprocedure,
  $old$    raise exception 'Choose an approver first' using errcode = 'check_violation';
  end if;$old$,
  $new$    raise exception 'Choose an approver first' using errcode = 'check_violation';
  end if;
  -- Dec 3 batch 47 (6b): the sender never approves their own round, so someone else must.
  if not exists (select 1 from unnest(approvers) p where p is distinct from auth.uid()) then
    raise exception 'You can''t approve work you send. Choose another approver first' using errcode = 'check_violation';
  end if;$new$,
  $old$  foreach person in array approvers loop
    perform public.open_round_request(new_round, person, coalesce(body, 'Files attached for approval'));$old$,
  $new$  foreach person in array approvers loop
    continue when person = auth.uid();
    perform public.open_round_request(new_round, person, coalesce(body, 'Files attached for approval'));$new$
);

select public.alhc_patch_function(
  'public.set_task_approvers(uuid,uuid[],text,date)'::regprocedure,
  $old$      raise exception 'A pending approval needs at least one approver; withdraw it instead' using errcode = 'check_violation';
    end if;$old$,
  $new$      raise exception 'A pending approval needs at least one approver; withdraw it instead' using errcode = 'check_violation';
    end if;
    -- Dec 3 batch 47 (6b): the round's sender can't be its only approver.
    if not exists (select 1 from unnest(wanted) w where w is distinct from r.sent_by) then
      raise exception 'The person who sent this for approval can''t approve it. Choose someone else' using errcode = 'check_violation';
    end if;$new$,
  $old$        where q.round_id = r.id and q.approver_id = person and q.status in ('pending', 'approved') and q.deleted_at is null
      ) then$old$,
  $new$        where q.round_id = r.id and q.approver_id = person and q.status in ('pending', 'approved') and q.deleted_at is null
      ) and person is distinct from r.sent_by then$new$
);

select public.alhc_patch_function(
  'public.hand_off_approval(uuid,uuid,text)'::regprocedure,
  $old$    raise exception 'Choose someone else to hand this off to' using errcode = 'check_violation';
  end if;$old$,
  $new$    raise exception 'Choose someone else to hand this off to' using errcode = 'check_violation';
  end if;
  -- Dec 3 batch 47 (6b): never to the person who sent the round.
  if new_approver is not distinct from r.sent_by then
    raise exception 'The person who sent this for approval can''t approve it. Choose someone else' using errcode = 'check_violation';
  end if;$new$
);
