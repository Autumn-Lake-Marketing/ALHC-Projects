-- Dec 3 batch 47, slice S1 (20261203010000_dec3_b47_approvals_a.sql): the preset approval outcome (note 4)
-- and no "Feedback received" step (note 11).
--   b4700001…01 b47a-owner@example.com     Oz Owner      (owns P)
--   b4700001…02 b47a-creator@example.com   Cr Creator    (Editor of P, creates the approval tasks)
--   b4700001…03 b47a-approver@example.com  Ap Approver   (Editor of P, the tasks' approver)
--   b4700001…04 b47a-assignee@example.com  As Assignee   (Commenter of P, the tasks' assignee)
--   b4700001…05 b47a-outsider@example.com  Ou Outsider   (in the workspace, not in P)

\set ON_ERROR_STOP 1

create temporary table b47a_ids (name text primary key, id uuid) on commit preserve rows;
grant all on b47a_ids to authenticated, anon, service_role;

insert into public.allowed_emails (email, note) values
  ('b47a-owner@example.com', 'batch 47 S1'), ('b47a-creator@example.com', 'batch 47 S1'),
  ('b47a-approver@example.com', 'batch 47 S1'), ('b47a-assignee@example.com', 'batch 47 S1'),
  ('b47a-outsider@example.com', 'batch 47 S1');
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('b4700001-0000-4000-8000-000000000001', 'b47a-owner@example.com', now(), '{"full_name":"Oz Owner"}'),
  ('b4700001-0000-4000-8000-000000000002', 'b47a-creator@example.com', now(), '{"full_name":"Cr Creator"}'),
  ('b4700001-0000-4000-8000-000000000003', 'b47a-approver@example.com', now(), '{"full_name":"Ap Approver"}'),
  ('b4700001-0000-4000-8000-000000000004', 'b47a-assignee@example.com', now(), '{"full_name":"As Assignee"}'),
  ('b4700001-0000-4000-8000-000000000005', 'b47a-outsider@example.com', now(), '{"full_name":"Ou Outsider"}');

-- 0. Grants and shape: the new check is invoker and for signed-in people only; the column is readable.
do $$
begin
  assert has_function_privilege('authenticated', 'public.approval_followup_changeable(uuid)', 'execute'), 'client call';
  assert not has_function_privilege('anon', 'public.approval_followup_changeable(uuid)', 'execute'), 'not anon';
  assert (select prosecdef from pg_proc where oid = 'public.approval_followup_changeable(uuid)'::regprocedure) = false,
    'invoker: about the caller only';
  assert has_function_privilege('authenticated', 'public.approval_followup_usable(uuid)', 'execute'), 'usable: client call';
  assert not has_function_privilege('anon', 'public.approval_followup_usable(uuid)', 'execute'), 'usable: not anon';
  assert has_column_privilege('authenticated', 'public.task_approval_settings', 'followup_set_by', 'select'), 'readable';
  assert not has_column_privilege('anon', 'public.task_approval_settings', 'followup_set_by', 'select'), 'nothing for anon';
  assert not has_column_privilege('authenticated', 'public.task_approval_settings', 'followup_set_by', 'update'),
    'only the database records who chose it';
  assert position('Mark the % as received first' in
    pg_get_functiondef('public.send_for_approval(uuid,text,uuid[],boolean,text,uuid)'::regprocedure)) = 0,
    'no more "mark it received" refusal';
end $$;

create temporary table b47a_flags on commit preserve rows as
  select allow_commenter_role from public.workspaces where id = '00000000-0000-4000-8000-000000000001';
update public.workspaces set allow_commenter_role = true where id = '00000000-0000-4000-8000-000000000001';

-- P (Doing, Done) owned by Oz; approval tasks created by Cr, assigned to As (a Commenter), approved by Ap:
--   fb  — note 11 (changes, then sent again without marking it received)
--   rj  — note 11 after a rejection
--   pre — note 4 (a preset "move to Done")
--   free — note 4 without a preset
set role authenticated;
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  p uuid;
  s uuid;
  done uuid;
begin
  insert into public.projects (workspace_id, name) values ('00000000-0000-4000-8000-000000000001', 'B47 S1') returning id into p;
  insert into public.sections (project_id, name) values (p, 'Doing') returning id into s;
  insert into public.sections (project_id, name) values (p, 'Done') returning id into done;
  perform public.add_project_member(p, 'b47a-creator@example.com', 'editor');
  perform public.add_project_member(p, 'b47a-approver@example.com', 'editor');
  perform public.add_project_member(p, 'b47a-assignee@example.com', 'commenter');
  insert into b47a_ids values ('p', p), ('s', s), ('done', done);
end $$;

select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
declare
  t uuid;
  label text;
begin
  foreach label in array array['fb', 'rj', 'pre', 'free'] loop
    t := public.create_task((select id from b47a_ids where name = 'p'), (select id from b47a_ids where name = 's'), 'B47 ' || label);
    update public.tasks set kind = 'approval', assignee_id = 'b4700001-0000-4000-8000-000000000004' where id = t;
    perform public.set_task_approvers(t, array['b4700001-0000-4000-8000-000000000003']::uuid[], 'any', null);
    insert into b47a_ids values (label, t);
  end loop;
  -- Round 1 of fb and rj goes out (sent by the creator).
  perform public.send_for_approval((select id from b47a_ids where name = 'fb'), 'v1', '{}', false, 'complete', null);
  perform public.send_for_approval((select id from b47a_ids where name = 'rj'), 'v1', '{}', false, 'complete', null);
end $$;

-- 1. Note 11: the approver asks for changes on fb and rejects rj.
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
begin
  perform public.decide_approval(
    (select id from public.approval_requests where task_id = (select id from b47a_ids where name = 'fb') and status = 'pending'),
    'changes_requested', 'Darker green, please');
  perform public.decide_approval(
    (select id from public.approval_requests where task_id = (select id from b47a_ids where name = 'rj') and status = 'pending'),
    'rejected', 'Not this direction');
  assert (public.task_approval_state((select id from b47a_ids where name = 'fb')) ->> 'paused')::boolean,
    'paused still reads "not sent again yet"';
end $$;

-- The assignee sends again straight away: no "Mark the feedback received" first.
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000004', false) is not null as ok \gset
do $$
declare
  fb uuid := (select id from b47a_ids where name = 'fb');
  rj uuid := (select id from b47a_ids where name = 'rj');
  r1 public.approval_rounds;
begin
  -- A send that refuses (no text, no files) leaves the feedback unread: the mark is rolled back with it.
  begin
    perform public.send_for_approval(fb, '', '{}', false, 'complete', null);
    raise exception 'an empty send is refused';
  exception when check_violation then null;
  end;
  assert (select acknowledged_at from public.approval_rounds where task_id = fb and round_number = 1) is null,
    'a refused send marks nothing read';

  perform public.send_for_approval(fb, 'v2, darker green', '{}', false, 'complete', null);
  select * into r1 from public.approval_rounds where task_id = fb and round_number = 1;
  assert r1.acknowledged_at is not null and r1.acknowledged_by = 'b4700001-0000-4000-8000-000000000004',
    'sending again marks round 1''s feedback read, by the sender';
  assert (public.task_approval_state(fb) ->> 'round_number')::int = 2, 'round 2 went out';
  assert (public.task_approval_state(fb) ->> 'status') = 'pending', 'and it''s waiting for approval';
  assert not coalesce((public.task_approval_state(fb) ->> 'paused')::boolean, false), 'not paused';
  assert not exists (select 1 from public.task_stories where task_id = fb and kind = 'approval_resubmitted'
                     and data ->> 'event' = 'acknowledged'), 'no "marked received" story';

  perform public.send_for_approval(rj, 'v2, new direction', '{}', false, 'complete', null);
  assert (select acknowledged_at from public.approval_rounds where task_id = rj and round_number = 1) is not null,
    'the same after a rejection';
  assert (public.task_approval_state(rj) ->> 'round_number')::int = 2, 'round 2 after the rejection';
end $$;

-- acknowledge_approval still works (the release on main, old data): changes on rj's round 2, then mark, then send.
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
begin
  perform public.decide_approval(
    (select id from public.approval_requests where task_id = (select id from b47a_ids where name = 'rj') and status = 'pending'),
    'changes_requested', 'Closer');
end $$;
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000004', false) is not null as ok \gset
do $$
declare
  rj uuid := (select id from b47a_ids where name = 'rj');
begin
  perform public.acknowledge_approval(rj);
  assert exists (select 1 from public.task_stories where task_id = rj and kind = 'approval_resubmitted'
                 and data ->> 'event' = 'acknowledged'), 'marking it received is still logged';
  perform public.send_for_approval(rj, 'v3', '{}', false, 'complete', null);
  assert (public.task_approval_state(rj) ->> 'round_number')::int = 3, 'round 3';
end $$;

-- 2. Note 4: the creator presets "move to Done" on pre.
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
declare
  pre uuid := (select id from b47a_ids where name = 'pre');
begin
  assert public.approval_followup_changeable(pre), 'no preset yet: anyone who may set it up';
  perform public.set_approval_followup(pre, 'move_section', (select id from b47a_ids where name = 'done'), true);
  assert (select followup_set_by from public.task_approval_settings where task_id = pre) = 'b4700001-0000-4000-8000-000000000002',
    'the setter is recorded';
  assert public.approval_followup_changeable(pre), 'the creator (and setter) may change it';
end $$;

-- The approver (an Editor, not the creator or setter) and the assignee may not change it.
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
declare
  pre uuid := (select id from b47a_ids where name = 'pre');
begin
  assert not public.approval_followup_changeable(pre), 'an Editor who didn''t set it';
  begin
    perform public.set_approval_followup(pre, 'notify', null, true);
    raise exception 'a different preset is refused';
  exception when insufficient_privilege then null;
  end;
  -- Saving the same outcome (other reminders) is fine and keeps who chose it.
  perform public.set_approval_followup(pre, 'move_section', (select id from b47a_ids where name = 'done'), false);
  assert (select followup_set_by from public.task_approval_settings where task_id = pre) = 'b4700001-0000-4000-8000-000000000002',
    'the same outcome again keeps the setter';
  assert (select reminders from public.task_approval_settings where task_id = pre) = false, 'and saves the reminders';
  begin
    perform public.send_for_approval(pre, 'v1', '{}', true, 'notify', null);
    raise exception 'an Editor can''t send another outcome';
  -- (Since S2, the only approver can't send it at all: "You can't approve work you send", note 6b.)
  exception when insufficient_privilege or check_violation then null;
  end;
end $$;

select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000004', false) is not null as ok \gset
do $$
declare
  pre uuid := (select id from b47a_ids where name = 'pre');
begin
  assert not public.approval_followup_changeable(pre), 'the assignee may not change it';
  assert public.approval_followup_usable(pre), 'the preset is usable: its chooser edits P';
  begin
    perform public.send_for_approval(pre, 'v1', '{}', false, 'complete', null);
    raise exception 'the assignee can''t send "complete" over the preset';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.send_for_approval(pre, 'v1', '{}', true, 'move_section', (select id from b47a_ids where name = 's'));
    raise exception 'nor another section';
  exception when insufficient_privilege then null;
  end;
  -- The preset itself goes out, though the assignee is only a Commenter of P.
  perform public.send_for_approval(pre, 'v1', '{}', true, 'move_section', (select id from b47a_ids where name = 'done'));
  assert (select after_approval from public.approval_rounds where task_id = pre and round_number = 1) = 'move_section'
     and (select move_section_id from public.approval_rounds where task_id = pre and round_number = 1)
         = (select id from b47a_ids where name = 'done'),
    'the round carries the preset';
end $$;

-- Changes, then the Owner sends a different outcome (allowed); changes again, then the creator does too.
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
begin
  perform public.decide_approval(
    (select id from public.approval_requests where task_id = (select id from b47a_ids where name = 'pre') and status = 'pending'),
    'changes_requested', 'Again');
end $$;
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  pre uuid := (select id from b47a_ids where name = 'pre');
begin
  assert public.approval_followup_changeable(pre), 'a project Owner may change it';
  perform public.send_for_approval(pre, 'v2', '{}', true, 'notify', null);
  assert (select after_approval from public.approval_rounds where task_id = pre and round_number = 2) = 'notify', 'the Owner''s outcome';
  assert (select after_approval from public.task_approval_settings where task_id = pre) = 'move_section',
    'a different outcome for one round leaves the setup alone';
end $$;
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
begin
  perform public.decide_approval(
    (select id from public.approval_requests where task_id = (select id from b47a_ids where name = 'pre') and status = 'pending'),
    'changes_requested', 'Once more');
end $$;
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
declare
  pre uuid := (select id from b47a_ids where name = 'pre');
begin
  perform public.send_for_approval(pre, 'v3', '{}', false, 'complete', null);
  assert (select after_approval from public.approval_rounds where task_id = pre and round_number = 3) = 'complete', 'the creator''s outcome';
end $$;

-- The Owner changes the preset: now the Owner is who chose it.
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  pre uuid := (select id from b47a_ids where name = 'pre');
begin
  perform public.set_approval_followup(pre, 'notify', null, true);
  assert (select followup_set_by from public.task_approval_settings where task_id = pre) = 'b4700001-0000-4000-8000-000000000001',
    'the Owner chose it now';
end $$;

-- Someone outside the project gets no answer but no.
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000005', false) is not null as ok \gset
do $$
begin
  assert not public.approval_followup_changeable((select id from b47a_ids where name = 'pre')), 'not for an outsider';
  assert not public.approval_followup_changeable((select id from b47a_ids where name = 'free')), 'not even without a preset';
  assert not public.approval_followup_usable((select id from b47a_ids where name = 'pre')), 'usable: no for an outsider';
end $$;

-- Without a preset, whoever may send picks the outcome (the assignee here).
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000004', false) is not null as ok \gset
do $$
declare
  free uuid := (select id from b47a_ids where name = 'free');
begin
  assert public.approval_followup_changeable(free), 'no preset: the assignee may choose';
  assert public.approval_followup_usable(free), 'no preset: nothing to carry out';
  perform public.send_for_approval(free, 'v1', '{}', true, 'notify', null);
  assert (select after_approval from public.approval_rounds where task_id = free and round_number = 1) = 'notify', 'their outcome';
end $$;

-- 3. Review fix F1: a preset section must be one the setter edits. Q (Q Done) is owned by Oz; Cr starts as a
--    Viewer of Q. "multi" is an approval task of P (created by Cr) that Oz also adds to Q.
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
declare
  q uuid;
  qdone uuid;
begin
  insert into public.projects (workspace_id, name) values ('00000000-0000-4000-8000-000000000001', 'B47 S1 Q') returning id into q;
  insert into public.sections (project_id, name) values (q, 'Q Done') returning id into qdone;
  perform public.add_project_member(q, 'b47a-creator@example.com', 'viewer');
  insert into b47a_ids values ('q', q), ('qdone', qdone);
end $$;

select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
declare
  t uuid;
  parent uuid;
  sub uuid;
begin
  t := public.create_task((select id from b47a_ids where name = 'p'), (select id from b47a_ids where name = 's'), 'B47 multi');
  update public.tasks set kind = 'approval', assignee_id = 'b4700001-0000-4000-8000-000000000004' where id = t;
  perform public.set_task_approvers(t, array['b4700001-0000-4000-8000-000000000003']::uuid[], 'any', null);
  insert into b47a_ids values ('multi', t);
  -- Review fix F2: an approval subtask (subtasks have no sections of their own).
  parent := public.create_task((select id from b47a_ids where name = 'p'), (select id from b47a_ids where name = 's'), 'B47 parent');
  sub := public.create_subtask(parent, 'B47 sub', null);
  update public.tasks set kind = 'approval', assignee_id = 'b4700001-0000-4000-8000-000000000004' where id = sub;
  perform public.set_task_approvers(sub, array['b4700001-0000-4000-8000-000000000003']::uuid[], 'any', null);
  insert into b47a_ids values ('sub', sub);
end $$;

select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
begin
  insert into public.task_projects (task_id, project_id, section_id)
  values ((select id from b47a_ids where name = 'multi'), (select id from b47a_ids where name = 'q'), null);
end $$;

select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
declare
  multi uuid := (select id from b47a_ids where name = 'multi');
begin
  assert public.has_task_role(multi, 'editor'), 'Cr edits the task (through P)';
  begin
    perform public.set_approval_followup(multi, 'move_section', (select id from b47a_ids where name = 'qdone'), true);
    raise exception 'a Viewer of Q can''t preset a move into Q';
  exception when insufficient_privilege then null;
  end;
  assert not exists (select 1 from public.task_approval_settings where task_id = multi and after_approval is not null),
    'nothing was saved';
end $$;

-- Oz makes Cr an Editor of Q; Cr presets "move to Q Done"; then Oz lowers Cr to Viewer of Q again.
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
begin
  perform public.update_project_member_role((select id from b47a_ids where name = 'q'), 'b4700001-0000-4000-8000-000000000002', 'editor');
end $$;
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000002', false) is not null as ok \gset
do $$
begin
  perform public.set_approval_followup((select id from b47a_ids where name = 'multi'), 'move_section',
    (select id from b47a_ids where name = 'qdone'), true);
  -- The subtask's preset: a section of its parent's project P (accepted as before).
  perform public.set_approval_followup((select id from b47a_ids where name = 'sub'), 'move_section',
    (select id from b47a_ids where name = 'done'), true);
end $$;
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000001', false) is not null as ok \gset
do $$
begin
  perform public.update_project_member_role((select id from b47a_ids where name = 'q'), 'b4700001-0000-4000-8000-000000000002', 'viewer');
end $$;

-- The assignee (a Commenter of P, not in Q): the preset's chooser no longer edits Q, so the preset doesn't
-- vouch for the move any more (sending it needs Editor of Q) and doesn't lock the outcome either.
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000004', false) is not null as ok \gset
do $$
declare
  multi uuid := (select id from b47a_ids where name = 'multi');
  sub uuid := (select id from b47a_ids where name = 'sub');
begin
  assert not public.approval_followup_changeable(multi), 'the assignee may not change the preset';
  assert not public.approval_followup_usable(multi), 'the preset''s move can''t be sent by the assignee (Ready for approval offers Change)';
  begin
    perform public.send_for_approval(multi, 'v1', '{}', true, 'move_section', (select id from b47a_ids where name = 'qdone'));
    raise exception 'a move into Q nobody involved edits is refused';
  exception when insufficient_privilege then null;
  end;
  perform public.send_for_approval(multi, 'v1', '{}', false, 'complete', null);
  assert (select after_approval from public.approval_rounds where task_id = multi and round_number = 1) = 'complete',
    'a preset that can''t be carried out leaves the outcome to the sender';

  -- F2: the subtask can't be moved to a section, so its preset doesn't lock it: the assignee still sends.
  assert not public.approval_followup_changeable(sub), 'the assignee may not change the subtask''s preset';
  assert not public.approval_followup_usable(sub), 'a subtask''s move preset is never usable';
  begin
    perform public.send_for_approval(sub, 'v1', '{}', true, 'move_section', (select id from b47a_ids where name = 'done'));
    raise exception 'a subtask has no section to move into';
  exception when check_violation then null;
  end;
  perform public.send_for_approval(sub, 'v1', '{}', true, 'notify', null);
  assert (select after_approval from public.approval_rounds where task_id = sub and round_number = 1) = 'notify',
    'the approval subtask went out';
end $$;

-- Review fix: a "move to a section" preset saved before batch 47 (nobody recorded as its chooser). The
-- assignee, a Commenter of P, can't send the move, so it doesn't lock the outcome; an Editor of P can.
reset role;
update public.task_approval_settings
set after_approval = 'move_section', after_section_id = (select id from b47a_ids where name = 'done'), followup_set_by = null
where task_id = (select id from b47a_ids where name = 'free');
set role authenticated;
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000003', false) is not null as ok \gset
do $$
declare
  free uuid := (select id from b47a_ids where name = 'free');
begin
  assert public.approval_followup_usable(free), 'an Editor of P can send the old preset''s move';
  perform public.decide_approval(
    (select id from public.approval_requests where task_id = free and status = 'pending'), 'changes_requested', 'Redo');
end $$;
select set_config('request.jwt.claim.sub', 'b4700001-0000-4000-8000-000000000004', false) is not null as ok \gset
do $$
declare
  free uuid := (select id from b47a_ids where name = 'free');
begin
  assert not public.approval_followup_changeable(free), 'the assignee may not change the old preset';
  assert not public.approval_followup_usable(free), 'but can''t send its move either';
  begin
    perform public.send_for_approval(free, 'v2', '{}', true, 'move_section', (select id from b47a_ids where name = 'done'));
    raise exception 'the old preset''s move is refused for a Commenter';
  exception when insufficient_privilege then null;
  end;
  perform public.send_for_approval(free, 'v2', '{}', false, 'complete', null);
  assert (select after_approval from public.approval_rounds where task_id = free and round_number = 2) = 'complete',
    'an unusable preset leaves the outcome to the sender (as approval_followup_usable said)';
end $$;

reset role;

update public.workspaces set allow_commenter_role = (select allow_commenter_role from b47a_flags)
where id = '00000000-0000-4000-8000-000000000001';

do $$ begin raise notice 'dec 3 batch 47 S1 (approvals) smoke: all assertions passed'; end $$;
