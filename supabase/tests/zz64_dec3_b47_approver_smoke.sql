-- Dec 3 batch 47, slice S2 (20261203020000_dec3_b47_approver_a.sql): the team approver's one decision panel
-- (pins + one message + Approve / Request changes, through submit_approval_review) and the rule that whoever
-- sends a round for approval never decides on it (Avi's note 6b).
--   a3100470…01 b47s2-owner@example.com    Oz Owner     (owns P)
--   a3100470…02 b47s2-editor@example.com   Ed Editor    (Editor of P, assignee: sends the rounds)
--   a3100470…03 b47s2-approver@example.com Al Approver  (Editor of P, approver)
--   a3100470…04 b47s2-second@example.com   Bea Second   (Editor of P, a second approver)
--   a3100470…05 b47s2-viewer@example.com   Vi Viewer    (Viewer of P)
--   a3100470…06 b47s2-outsider@example.com Ou Outsider  (allowlisted, not in P)

\set ON_ERROR_STOP 1

create temporary table b47s2_ids (name text primary key, id uuid) on commit preserve rows;
grant all on b47s2_ids to authenticated, anon, service_role;

insert into public.allowed_emails (email, note) values
  ('b47s2-owner@example.com', 'batch 47 s2'), ('b47s2-editor@example.com', 'batch 47 s2'),
  ('b47s2-approver@example.com', 'batch 47 s2'), ('b47s2-second@example.com', 'batch 47 s2'),
  ('b47s2-viewer@example.com', 'batch 47 s2'), ('b47s2-outsider@example.com', 'batch 47 s2');
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('a3100470-0000-4000-8000-000000000001', 'b47s2-owner@example.com', now(), '{"full_name":"Oz Owner"}'),
  ('a3100470-0000-4000-8000-000000000002', 'b47s2-editor@example.com', now(), '{"full_name":"Ed Editor"}'),
  ('a3100470-0000-4000-8000-000000000003', 'b47s2-approver@example.com', now(), '{"full_name":"Al Approver"}'),
  ('a3100470-0000-4000-8000-000000000004', 'b47s2-second@example.com', now(), '{"full_name":"Bea Second"}'),
  ('a3100470-0000-4000-8000-000000000005', 'b47s2-viewer@example.com', now(), '{"full_name":"Vi Viewer"}'),
  ('a3100470-0000-4000-8000-000000000006', 'b47s2-outsider@example.com', now(), '{"full_name":"Ou Outsider"}');

-- 0. Grants and shape.
do $$
begin
  assert has_function_privilege('authenticated', 'public.submit_approval_review(uuid,text,text,jsonb)', 'execute'), 'client call';
  assert not has_function_privilege('anon', 'public.submit_approval_review(uuid,text,text,jsonb)', 'execute'), 'not anon';
  assert (select prosecdef from pg_proc where oid = 'public.submit_approval_review(uuid,text,text,jsonb)'::regprocedure), 'definer';
  assert (select proconfig from pg_proc where oid = 'public.submit_approval_review(uuid,text,text,jsonb)'::regprocedure)
    = array['search_path=""'], 'empty search_path';
  assert has_table_privilege('authenticated', 'public.approval_round_pins', 'select'), 'read with the task';
  assert not has_table_privilege('authenticated', 'public.approval_round_pins', 'insert'), 'only the RPC writes';
  assert not has_table_privilege('authenticated', 'public.approval_round_pins', 'update'), 'pins never change';
  assert not has_table_privilege('authenticated', 'public.approval_round_pins', 'truncate'), 'no truncate';
  assert not has_table_privilege('anon', 'public.approval_round_pins', 'select'), 'nothing for anon';
  assert (select relrowsecurity from pg_class where oid = 'public.approval_round_pins'::regclass), 'RLS on';
  assert position('sr.sent_by = auth.uid()' in pg_get_functiondef('public.decide_approval(uuid,text,text)'::regprocedure)) > 0,
    'decide_approval refuses the round''s sender';
  assert position('continue when person = auth.uid()' in pg_get_functiondef('public.send_for_approval(uuid,text,uuid[],boolean,text,uuid)'::regprocedure)) > 0,
    'send_for_approval opens no request for the sender';
  assert position('person is distinct from r.sent_by' in pg_get_functiondef('public.set_task_approvers(uuid,uuid[],text,date)'::regprocedure)) > 0,
    'set_task_approvers opens none for the sender mid-round';
  assert position('new_approver is not distinct from r.sent_by' in pg_get_functiondef('public.hand_off_approval(uuid,uuid,text)'::regprocedure)) > 0,
    'hand_off_approval never to the sender';
end $$;

-- P with a section; approval tasks assigned to Ed, each with two files (only the first goes in the round).
--   pins  — approvers {Ed, Al}, Everyone must approve: Ed sends; Al asks for changes with pins
--   solo  — approvers {Ed} only: Ed can't send it (nobody else approves)
--   ok    — approvers {Al}: bad pin payloads are refused; then Al approves with a pin (the task completes)
--   own   — approvers {Oz, Al}: Oz sends; a request for Oz (an older round) is refused when Oz decides
--   mid   — approvers {Al}: Ed sends; Oz adds Ed mid-round (no request), can't leave only Ed; no hand-off to Ed
set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100470-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  p uuid;
  s uuid;
  t uuid;
  a uuid;
  b uuid;
  label text;
begin
  insert into public.projects (workspace_id, name) values ('00000000-0000-4000-8000-000000000001', 'B47 S2 Requests') returning id into p;
  insert into public.sections (project_id, name) values (p, 'Doing') returning id into s;
  perform public.add_project_member(p, 'b47s2-editor@example.com', 'editor');
  perform public.add_project_member(p, 'b47s2-approver@example.com', 'editor');
  perform public.add_project_member(p, 'b47s2-second@example.com', 'editor');
  perform public.add_project_member(p, 'b47s2-viewer@example.com', 'viewer');
  insert into b47s2_ids values ('p', p), ('s', s);
  foreach label in array array['pins', 'solo', 'ok', 'own', 'mid'] loop
    t := public.create_task(p, s, 'B47 S2 ' || label);
    update public.tasks set kind = 'approval', assignee_id = 'a3100470-0000-4000-8000-000000000002' where id = t;
    insert into public.task_attachments (task_id, storage_path, file_name, content_type, size_bytes)
    values (t, t::text || '/b47s2-' || label || '.png', label || '.png', 'image/png', 1000) returning id into a;
    insert into public.task_attachments (task_id, storage_path, file_name, content_type, size_bytes)
    values (t, t::text || '/b47s2-' || label || '-extra.png', label || '-extra.png', 'image/png', 1000) returning id into b;
    insert into b47s2_ids values (label, t), (label || '_file', a), (label || '_extra', b);
  end loop;
  perform public.set_task_approvers((select id from b47s2_ids where name = 'pins'),
    array['a3100470-0000-4000-8000-000000000002', 'a3100470-0000-4000-8000-000000000003']::uuid[], 'all', null);
  perform public.set_task_approvers((select id from b47s2_ids where name = 'solo'),
    array['a3100470-0000-4000-8000-000000000002']::uuid[], 'any', null);
  perform public.set_task_approvers((select id from b47s2_ids where name = 'ok'),
    array['a3100470-0000-4000-8000-000000000003']::uuid[], 'any', null);
  perform public.set_task_approvers((select id from b47s2_ids where name = 'own'),
    array['a3100470-0000-4000-8000-000000000001', 'a3100470-0000-4000-8000-000000000003']::uuid[], 'all', null);
  perform public.set_task_approvers((select id from b47s2_ids where name = 'mid'),
    array['a3100470-0000-4000-8000-000000000003']::uuid[], 'any', null);
end $$;

-- 1. Ed sends. The sender gets no request of their own; a round only they could approve is refused.
select set_config('request.jwt.claim.sub', 'a3100470-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
declare
  r uuid;
  label text;
begin
  foreach label in array array['pins', 'ok', 'mid'] loop
    r := public.send_for_approval((select id from b47s2_ids where name = label), 'Final',
      array[(select id from b47s2_ids where name = label || '_file')], false, 'complete', null);
    insert into b47s2_ids values (label || '_round', r);
  end loop;
  r := (select id from b47s2_ids where name = 'pins_round');
  assert (select count(*) from public.approval_requests where round_id = r and approver_id = 'a3100470-0000-4000-8000-000000000002') = 0,
    'the sender has no request in their own round';
  assert (select count(*) from public.approval_requests where round_id = r and approver_id = 'a3100470-0000-4000-8000-000000000003' and status = 'pending') = 1,
    'the other approver does';
  insert into b47s2_ids values ('pins_request', (select id from public.approval_requests where round_id = r and approver_id = 'a3100470-0000-4000-8000-000000000003'));
  insert into b47s2_ids values ('ok_request', (select id from public.approval_requests where round_id = (select id from b47s2_ids where name = 'ok_round')));
  insert into b47s2_ids values ('mid_request', (select id from public.approval_requests where round_id = (select id from b47s2_ids where name = 'mid_round')));
  begin
    perform public.send_for_approval((select id from b47s2_ids where name = 'solo'), 'Final',
      array[(select id from b47s2_ids where name = 'solo_file')], false, 'complete', null);
    raise exception 'a round only the sender could approve must be refused';
  exception when check_violation then
    assert sqlerrm like 'You can''t approve work you send%', sqlerrm;
  end;
  assert not exists (select 1 from public.approval_rounds where task_id = (select id from b47s2_ids where name = 'solo')), 'no round';
  -- The sender can't decide through the panel either (no request of theirs; someone else's is refused).
  begin
    perform public.submit_approval_review((select id from b47s2_ids where name = 'pins_request'), 'approved', null, '[]'::jsonb);
    raise exception 'someone else''s request must be refused';
  exception when insufficient_privilege then null;
  end;
end $$;

-- 2. Al asks for changes with two pins and a message: the pins are saved and the round settles as through
--    decide_approval (Everyone must approve: changes end it).
select set_config('request.jwt.claim.sub', 'a3100470-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
declare
  f uuid := (select id from b47s2_ids where name = 'pins_file');
  q uuid := (select id from b47s2_ids where name = 'pins_request');
begin
  perform public.submit_approval_review(q, 'changes_requested', E'✗ pins.png: Logo too small · Wrong blue\n\nPlease fix both.',
    jsonb_build_array(
      jsonb_build_object('attachment_id', f, 'x', 0.25, 'y', 0.5, 'page', null, 'time_seconds', null, 'body', '  Logo too small '),
      jsonb_build_object('attachment_id', f, 'x', 0.75, 'y', 0.1, 'body', 'Wrong blue')
    ));
  assert (select count(*) from public.approval_round_pins where request_id = q) = 2, 'two pins';
  assert (select body from public.approval_round_pins where request_id = q and number = 1) = 'Logo too small', 'trimmed, numbered in order';
  assert (select author_id from public.approval_round_pins where request_id = q and number = 2) = 'a3100470-0000-4000-8000-000000000003', 'by Al';
  assert (select task_id from public.approval_round_pins where request_id = q and number = 2) = (select id from b47s2_ids where name = 'pins'), 'on the task';
  assert (select status from public.approval_requests where id = q) = 'changes_requested', 'decided';
  assert (select status from public.approval_rounds where id = (select id from b47s2_ids where name = 'pins_round')) = 'changes_requested', 'the round settled';
  assert (select decision_note from public.approval_requests where id = q) like '✗ pins.png: Logo too small%', 'the note kept';
end $$;

-- 3. Bad payloads change nothing; Reject takes no pins; a non-approver is refused. Then Al approves with a pin
--    and the round's "When it's approved" (complete) runs.
do $$
declare
  f uuid := (select id from b47s2_ids where name = 'ok_file');
  q uuid := (select id from b47s2_ids where name = 'ok_request');
  many jsonb := '[]'::jsonb;
begin
  begin
    perform public.submit_approval_review(q, 'changes_requested', 'x',
      jsonb_build_array(jsonb_build_object('attachment_id', (select id from b47s2_ids where name = 'ok_extra'), 'x', 0.5, 'y', 0.5, 'body', 'Not in the round')));
    raise exception 'a pin on a file outside the round must be refused';
  exception when check_violation then null;
  end;
  begin
    perform public.submit_approval_review(q, 'changes_requested', 'x',
      jsonb_build_array(jsonb_build_object('attachment_id', f, 'x', 0.5, 'y', 0.5, 'body', '   ')));
    raise exception 'a blank pin must be refused';
  exception when check_violation then null;
  end;
  begin
    perform public.submit_approval_review(q, 'changes_requested', 'x',
      jsonb_build_array(jsonb_build_object('attachment_id', f, 'x', 1.5, 'y', 0.5, 'body', 'Off the file')));
    raise exception 'a pin off the file must be refused';
  exception when check_violation then null;
  end;
  begin
    perform public.submit_approval_review(q, 'changes_requested', 'x',
      jsonb_build_array(jsonb_build_object('attachment_id', f, 'x', 0.5, 'body', 'Half a point')));
    raise exception 'x without y must be refused';
  exception when check_violation then null;
  end;
  for i in 1 .. 51 loop
    many := many || jsonb_build_array(jsonb_build_object('attachment_id', f, 'x', 0.5, 'y', 0.5, 'body', 'Pin ' || i));
  end loop;
  begin
    perform public.submit_approval_review(q, 'changes_requested', 'x', many);
    raise exception '51 pins must be refused';
  exception when check_violation then null;
  end;
  begin
    perform public.submit_approval_review(q, 'rejected', 'No',
      jsonb_build_array(jsonb_build_object('attachment_id', f, 'x', 0.5, 'y', 0.5, 'body', 'Pin')));
    raise exception 'Reject with pins must be refused';
  exception when check_violation then null;
  end;
  begin
    perform public.submit_approval_review(q, 'changes_requested', '   ', '[]'::jsonb);
    raise exception 'changes without a note must be refused (decide_approval''s rule)';
  exception when check_violation then null;
  end;
  assert not exists (select 1 from public.approval_round_pins where request_id = q), 'nothing written';
  assert (select status from public.approval_requests where id = q) = 'pending', 'still open';
end $$;

select set_config('request.jwt.claim.sub', 'a3100470-0000-4000-8000-000000000004', false) is not null as ok \gset
do $$
begin
  perform public.submit_approval_review((select id from b47s2_ids where name = 'ok_request'), 'approved', null, '[]'::jsonb);
  raise exception 'a non-approver must be refused';
exception when insufficient_privilege then null;
end $$;

select set_config('request.jwt.claim.sub', 'a3100470-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
declare
  f uuid := (select id from b47s2_ids where name = 'ok_file');
  q uuid := (select id from b47s2_ids where name = 'ok_request');
begin
  perform public.submit_approval_review(q, 'approved', E'✓ ok.png: approved\n\nLooks great.',
    jsonb_build_array(jsonb_build_object('attachment_id', f, 'x', 0.1, 'y', 0.9, 'body', 'Nice touch')));
  assert (select count(*) from public.approval_round_pins where request_id = q) = 1, 'a pin with an approval too';
  assert (select status from public.approval_rounds where id = (select id from b47s2_ids where name = 'ok_round')) = 'approved', 'approved';
  assert (select completed_at from public.tasks where id = (select id from b47s2_ids where name = 'ok')) is not null,
    'When it''s approved ran (the task completed)';
  begin
    perform public.submit_approval_review(q, 'approved', null, '[]'::jsonb);
    raise exception 'a decided request must be refused';
  exception when check_violation then null;
  end;
end $$;

-- 4. Oz sends "own" (approvers {Oz, Al}): no request for Oz. A request for Oz in that round (as an older round
--    could have) is refused when Oz decides, through either path.
select set_config('request.jwt.claim.sub', 'a3100470-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  r uuid;
begin
  r := public.send_for_approval((select id from b47s2_ids where name = 'own'), 'Final',
    array[(select id from b47s2_ids where name = 'own_file')], false, 'complete', null);
  insert into b47s2_ids values ('own_round', r);
  assert not exists (select 1 from public.approval_requests where round_id = r and approver_id = 'a3100470-0000-4000-8000-000000000001'),
    'no request for the sender';
end $$;
reset role;
select public.open_round_request((select id from b47s2_ids where name = 'own_round'), 'a3100470-0000-4000-8000-000000000001', 'Older round') is null as ok \gset
insert into b47s2_ids select 'own_request', id from public.approval_requests
where round_id = (select id from b47s2_ids where name = 'own_round') and approver_id = 'a3100470-0000-4000-8000-000000000001';
set role authenticated;
select set_config('request.jwt.claim.sub', 'a3100470-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  q uuid := (select id from b47s2_ids where name = 'own_request');
begin
  assert q is not null, 'the older request exists';
  begin
    perform public.decide_approval(q, 'approved', null);
    raise exception 'the sender must not decide';
  exception when insufficient_privilege then
    assert sqlerrm like 'You sent this for approval%', sqlerrm;
  end;
  begin
    perform public.submit_approval_review(q, 'approved', null, '[]'::jsonb);
    raise exception 'the sender must not decide through the panel';
  exception when insufficient_privilege then null;
  end;
  assert (select status from public.approval_requests where id = q) = 'pending', 'unchanged';
end $$;

-- 5. Mid-round: Oz adds Ed (the sender) — no request for Ed; leaving only Ed is refused; Al can't hand off to Ed.
do $$
declare
  t uuid := (select id from b47s2_ids where name = 'mid');
  r uuid := (select id from b47s2_ids where name = 'mid_round');
begin
  perform public.set_task_approvers(t, array['a3100470-0000-4000-8000-000000000002', 'a3100470-0000-4000-8000-000000000003']::uuid[], 'any', null);
  assert not exists (select 1 from public.approval_requests where round_id = r and approver_id = 'a3100470-0000-4000-8000-000000000002'),
    'no request for the sender mid-round';
  begin
    perform public.set_task_approvers(t, array['a3100470-0000-4000-8000-000000000002']::uuid[], 'any', null);
    raise exception 'the sender alone must be refused';
  exception when check_violation then
    assert sqlerrm like 'The person who sent this for approval%', sqlerrm;
  end;
  perform public.set_task_approvers(t, array['a3100470-0000-4000-8000-000000000003']::uuid[], 'any', null);
end $$;
select set_config('request.jwt.claim.sub', 'a3100470-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
begin
  perform public.hand_off_approval((select id from b47s2_ids where name = 'mid'), 'a3100470-0000-4000-8000-000000000002', 'Over to you');
  raise exception 'a hand-off to the sender must be refused';
exception when check_violation then
  assert sqlerrm like 'The person who sent this for approval%', sqlerrm;
end $$;
do $$
begin
  -- Someone else is fine.
  perform public.hand_off_approval((select id from b47s2_ids where name = 'mid'), 'a3100470-0000-4000-8000-000000000004', 'Over to Bea');
  assert exists (select 1 from public.approval_requests where round_id = (select id from b47s2_ids where name = 'mid_round')
    and approver_id = 'a3100470-0000-4000-8000-000000000004' and status = 'pending'), 'handed off to Bea';
end $$;

-- 6. Visibility: the task's Viewer reads the pins; someone outside the project reads none.
select set_config('request.jwt.claim.sub', 'a3100470-0000-4000-8000-000000000005', false) is not null as ok \gset
do $$
begin
  assert (select count(*) from public.approval_round_pins where task_id = (select id from b47s2_ids where name = 'pins')) = 2, 'a Viewer reads them';
end $$;
select set_config('request.jwt.claim.sub', 'a3100470-0000-4000-8000-000000000006', false) is not null as ok \gset
do $$
begin
  assert (select count(*) from public.approval_round_pins where task_id in (select id from b47s2_ids)) = 0, 'an outsider reads none';
  begin
    perform public.submit_approval_review((select id from b47s2_ids where name = 'mid_request'), 'approved', null, '[]'::jsonb);
    raise exception 'an outsider must be refused';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

do $$ begin raise notice 'dec 3 batch 47 s2 smoke: all assertions passed'; end $$;
