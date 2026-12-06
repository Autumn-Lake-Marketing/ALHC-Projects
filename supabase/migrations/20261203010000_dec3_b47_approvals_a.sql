-- Dec 3 batch 47, slice S1 (Avi's notes 2026-12-03, notes 4 and 11): the approval card's database half.
-- Additive only: one new column, one new invoker function, and asserted patches of two existing functions.
-- No object or row is removed and there is no tail.
--
--   Note 4. "What happens when it's approved" is chosen once, in the approval setup. Ready for approval uses
--      that preset as is; only the task's creator, whoever chose it (task_approval_settings.followup_set_by,
--      new), or a project Owner may send a different outcome or change the preset. send_for_approval and
--      set_approval_followup enforce it (insufficient_privilege). A task without a preset is unchanged:
--      whoever may send picks the outcome. The preset's own section no longer needs the sender to be an
--      Editor of its project (a Commenter assignee sends with the setup's "move to Done") while whoever chose
--      it is an Editor there (set_approval_followup requires that when the section is picked). A "move to a
--      section" preset that can't be carried out (the section isn't in the task's own projects, e.g. on a
--      subtask, or nobody involved edits that project) doesn't lock the outcome.
--   Note 11. No "Feedback received" / "Rejection received" step: after changes or a rejection the assignee
--      uploads a new version and sends again. send_for_approval marks the last round's feedback read itself
--      (rolled back with the send if anything refuses) instead of refusing. acknowledge_approval stays (the
--      release on main and old data); task_approval_state.paused now means "changes / rejection not sent
--      again yet".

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

-- 1. Who chose the outcome ---------------------------------------------------------------------------------

alter table public.task_approval_settings
  add column if not exists followup_set_by uuid references public.profiles (id);

create index if not exists task_approval_settings_followup_set_by_idx
  on public.task_approval_settings (followup_set_by);

comment on column public.task_approval_settings.followup_set_by is
  'Dec 3 batch 47 (note 4): who last chose what happens when it''s approved (null = an automation, or set '
  'before batch 47). With the task''s creator and the project''s Owners, the only people who may change it.';

-- 2. May the caller change the outcome? ---------------------------------------------------------------------
-- Invoker (about the caller only): true when there's no preset yet, or the caller is a project Owner of the
-- task (Admin+ by their own role: Owners, and Admins from before batch 36), the task's creator, or whoever
-- chose the preset. The assignee alone may not: the preset is what protects the outcome from the sender.

create or replace function public.approval_followup_changeable(target_task uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select public.has_task_role(target_task, 'viewer') and (
    not exists (
      select 1 from public.task_approval_settings s where s.task_id = target_task and s.after_approval is not null
    )
    or public.has_task_role(target_task, 'admin')
    or exists (select 1 from public.tasks t where t.id = target_task and t.created_by = (select auth.uid()))
    or exists (
      select 1 from public.task_approval_settings s
      where s.task_id = target_task and s.followup_set_by = (select auth.uid())
    )
  );
$$;

comment on function public.approval_followup_changeable(uuid) is
  'Dec 3 batch 47 (note 4): whether the caller may change what happens when the approval task is approved '
  '(no preset yet, or the caller is a project Owner, the task''s creator, or whoever chose the preset).';

revoke all on function public.approval_followup_changeable(uuid) from public, anon;
grant execute on function public.approval_followup_changeable(uuid) to authenticated;
select public.alhc_revoke_anon_execute(array['approval_followup_changeable(uuid)']);

-- 2b. Can the caller send the preset as is? ----------------------------------------------------------------
-- Review fix: the same rule as send_for_approval's preset_usable (below), for Ready for approval. A "move to a
-- section" preset can be sent only while the section is in one of the task's own projects (a subtask has
-- none) and whoever chose it, or the caller, is an Editor there. When it can't, the preset doesn't lock the
-- outcome and the dialog lets the sender pick another. Definer only because whoever chose the preset's role
-- is read with profile_project_role (internal); it answers about the caller and a task they can read, and
-- returns a yes / no only.

create or replace function public.approval_followup_usable(target_task uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  settings public.task_approval_settings;
  preset_project uuid;
begin
  if not public.has_task_role(target_task, 'viewer') then
    return false;
  end if;
  select * into settings from public.task_approval_settings where task_id = target_task;
  if settings.after_approval is distinct from 'move_section' then
    return true;
  end if;
  select s.project_id into preset_project from public.sections s
  join public.task_projects tp on tp.project_id = s.project_id and tp.task_id = target_task and tp.deleted_at is null
  where s.id = settings.after_section_id and s.deleted_at is null
  limit 1;
  return preset_project is not null and (
    (settings.followup_set_by is not null
      and public.project_role_rank(public.profile_project_role(settings.followup_set_by, preset_project))
        >= public.project_role_rank('editor'))
    or public.has_project_role(preset_project, 'editor')
  );
end;
$$;

comment on function public.approval_followup_usable(uuid) is
  'Dec 3 batch 47 review fix: whether the caller can send the approval task''s preset outcome as is (mirrors '
  'send_for_approval''s preset_usable). False for a task the caller can''t read.';

revoke all on function public.approval_followup_usable(uuid) from public, anon;
grant execute on function public.approval_followup_usable(uuid) to authenticated;
select public.alhc_revoke_anon_execute(array['approval_followup_usable(uuid)']);

-- 3. send_for_approval: the preset outcome (note 4) and no "mark it received" step (note 11) -----------------

select public.alhc_patch_function(
  'public.send_for_approval(uuid,text,uuid[],boolean,text,uuid)'::regprocedure,
  E'  approvers uuid[];\nbegin',
  E'  approvers uuid[];\n  preset_locked boolean := false;\n  preset_project uuid;\n  preset_vouched boolean := false;\n  preset_usable boolean := true;\nbegin',

  E'  if found and last_round.status in (''changes_requested'', ''rejected'') and last_round.acknowledged_at is null then\n'
  '    raise exception ''Mark the % as received first'', case when last_round.status = ''rejected'' then ''rejection'' else ''feedback'' end\n'
  '      using errcode = ''check_violation'';\n'
  '  end if;',
  E'  -- Dec 3 batch 47 (note 11): no Feedback received step. Sending again marks the last round''s feedback read\n'
  '  -- (rolled back with the send if anything below refuses).\n'
  '  if found and last_round.status in (''changes_requested'', ''rejected'') and last_round.acknowledged_at is null then\n'
  '    update public.approval_rounds set acknowledged_at = now(), acknowledged_by = auth.uid(), updated_at = now()\n'
  '    where id = last_round.id;\n'
  '  end if;',

  E'  after := case when coalesce(more_steps, false) then coalesce(after_approval, ''notify'') else ''complete'' end;',
  E'  after := case when coalesce(more_steps, false) then coalesce(after_approval, ''notify'') else ''complete'' end;\n'
  '  -- Dec 3 batch 47 (note 4): the setup''s outcome is used. Only the task''s creator, whoever chose it, or a\n'
  '  -- project Owner may send a different one.\n'
  '  select * into settings from public.task_approval_settings where task_id = target_task;\n'
  '  -- A "move to a section" preset binds the sender only while it can be carried out: the section is still in\n'
  '  -- one of this task''s own projects (a subtask has none) and either the sender or whoever chose the preset\n'
  '  -- is an Editor there. A preset that can''t be used leaves the outcome to the sender, as before.\n'
  '  if settings.after_approval = ''move_section'' then\n'
  '    select s.project_id into preset_project from public.sections s\n'
  '    join public.task_projects tp on tp.project_id = s.project_id and tp.task_id = target_task and tp.deleted_at is null\n'
  '    where s.id = settings.after_section_id and s.deleted_at is null\n'
  '    limit 1;\n'
  '    preset_vouched := preset_project is not null and settings.followup_set_by is not null\n'
  '      and public.project_role_rank(public.profile_project_role(settings.followup_set_by, preset_project))\n'
  '        >= public.project_role_rank(''editor'');\n'
  '    preset_usable := preset_project is not null and (preset_vouched or public.has_project_role(preset_project, ''editor''));\n'
  '  end if;\n'
  '  preset_locked := settings.after_approval is not null and preset_usable\n'
  '    and not public.approval_followup_changeable(target_task);\n'
  '  if preset_locked and (after is distinct from settings.after_approval\n'
  '      or (after = ''move_section'' and move_section is distinct from settings.after_section_id)) then\n'
  '    raise exception ''Only the task''''s creator, whoever set up the approval, or a project Owner can change what happens when it''''s approved''\n'
  '      using errcode = ''insufficient_privilege'';\n'
  '  end if;',

  E'    if not public.has_project_role((select s.project_id from public.sections s where s.id = move_section), ''editor'') then',
  E'    -- Dec 3 batch 47 (note 4): the setup''s own section needs no Editor role from whoever sends, as long as\n'
  '    -- whoever chose it is still an Editor of its project.\n'
  '    if not (preset_vouched and move_section is not distinct from settings.after_section_id)\n'
  '       and not public.has_project_role((select s.project_id from public.sections s where s.id = move_section), ''editor'') then'
);

-- 4. set_approval_followup: only the creator, the setter, or an Owner change a preset; record who chose it ----

select public.alhc_patch_function(
  'public.set_approval_followup(uuid,text,uuid,boolean)'::regprocedure,
  E'declare\n  t public.tasks;\nbegin',
  E'declare\n  t public.tasks;\n  prev public.task_approval_settings;\n  changed boolean;\nbegin',

  E'  insert into public.task_approval_settings as s (task_id, updated_by, after_approval, after_section_id, reminders)',
  E'  -- Dec 3 batch 47 (note 4): a preset outcome is changed only by the task''s creator, whoever chose it, or a\n'
  '  -- project Owner; saving the same outcome again (with other reminders) is anyone''s who may set it up.\n'
  '  select * into prev from public.task_approval_settings where task_id = target_task for update;\n'
  '  changed := prev.after_approval is null or prev.after_approval is distinct from coalesce(followup, ''complete'')\n'
  '    or (coalesce(followup, ''complete'') = ''move_section'' and prev.after_section_id is distinct from followup_section);\n'
  '  if changed and prev.after_approval is not null and not public.approval_followup_changeable(target_task) then\n'
  '    raise exception ''Only the task''''s creator, whoever set up the approval, or a project Owner can change what happens when it''''s approved''\n'
  '      using errcode = ''insufficient_privilege'';\n'
  '  end if;\n'
  '  -- The preset''s section is moved into later without checking whoever sends, so whoever picks it must be an\n'
  '  -- Editor of its project.\n'
  '  if changed and coalesce(followup, ''complete'') = ''move_section''\n'
  '     and not public.has_project_role((select s.project_id from public.sections s where s.id = followup_section), ''editor'') then\n'
  '    raise exception ''You need Editor access to that project to move the task there'' using errcode = ''insufficient_privilege'';\n'
  '  end if;\n'
  '  insert into public.task_approval_settings as s (task_id, updated_by, after_approval, after_section_id, reminders)',

  E'  return jsonb_build_object(''after_approval'', coalesce(followup, ''complete''),',
  E'  if changed then\n'
  '    update public.task_approval_settings set followup_set_by = auth.uid() where task_id = target_task;\n'
  '  end if;\n'
  '  return jsonb_build_object(''after_approval'', coalesce(followup, ''complete''),'
);
