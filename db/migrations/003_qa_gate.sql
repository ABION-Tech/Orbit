-- QA gate: AI check results are stored per post on the server, tied to the exact wording that was checked.
-- When a workspace turns on require_qa, a post cannot move to pending_approval unless its latest check passed for its current wording.
alter table workspaces add column if not exists require_qa boolean not null default false;
revoke update on workspaces from authenticated;
grant update (name, require_qa) on workspaces to authenticated;       -- the monthly AI cap is no longer editable by members

-- Fingerprint of the wording an approval would cover (same fields the API locks after draft).
create or replace function content_hash(d jsonb, plat text) returns text language sql immutable as
$$ select md5(jsonb_build_array(d->'caption', d->'cap', d->'cta', d->'tags', d->'brief', d->'fmt', plat)::text) $$;

create table if not exists qa_results (
  id bigserial primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  content_id uuid not null references content_items(id) on delete cascade,
  task_id uuid not null references ai_tasks(id),
  content_hash text not null,
  verdict text not null check (verdict in ('approve','revise')),
  score integer check (score between 1 and 10),
  issues jsonb not null default '[]',
  created_by uuid not null,
  created_at timestamptz not null default now()
);
create index if not exists qa_results_content on qa_results (content_id, id desc);
alter table qa_results enable row level security; alter table qa_results force row level security;
drop policy if exists qa_select on qa_results; create policy qa_select on qa_results for select using (is_member(workspace_id));
grant select on qa_results to authenticated;                          -- written only by record_qa
grant usage on sequence qa_results_id_seq to authenticated;

-- Only the person who ran a QA task can record its results, only for a post that has not changed since it was read.
create or replace function record_qa(p_content uuid, p_task uuid, p_version int, p_verdict text, p_score int, p_issues jsonb) returns void language plpgsql security definer set search_path = public as $$
declare c content_items%rowtype;
begin
  select * into c from content_items where id = p_content;
  if not found or not is_member(c.workspace_id) then raise exception 'Not found' using errcode = 'ORB03'; end if;
  if not has_role(c.workspace_id, array['owner','admin','editor']) then raise exception 'Your role cannot record checks' using errcode = '42501'; end if;
  if p_verdict not in ('approve','revise') then raise exception 'Invalid verdict' using errcode = '23514'; end if;
  if not exists (select 1 from ai_tasks where id = p_task and workspace_id = c.workspace_id and created_by = auth.uid() and kind = 'qa' and status = 'running') then raise exception 'Not found' using errcode = 'ORB03'; end if;
  if c.version <> p_version then raise exception 'The post changed while it was being checked. Check it again.' using errcode = 'ORB04'; end if;
  insert into qa_results (workspace_id, content_id, task_id, content_hash, verdict, score, issues, created_by)
  values (c.workspace_id, c.id, p_task, content_hash(c.data, c.platform), p_verdict, p_score, coalesce(p_issues, '[]'), auth.uid());
end $$;
revoke all on function record_qa(uuid, uuid, int, text, int, jsonb) from public;
grant execute on function record_qa(uuid, uuid, int, text, int, jsonb) to authenticated;

create or replace function content_guard() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  if new.workspace_id <> old.workspace_id then raise exception 'workspace cannot change' using errcode = '42501'; end if;
  if new.status is distinct from old.status then
    if new.status in ('approved','scheduled') and not has_role(new.workspace_id, array['owner','admin']) then
      raise exception 'Only an owner or admin can approve or schedule' using errcode = '42501';
    end if;
    if new.status = 'posted' and coalesce(new.platform_post_id, '') = '' then
      raise exception 'A post cannot be marked posted without a platform post id' using errcode = '23514';
    end if;
    if new.status = 'pending_approval' and (select require_qa from workspaces where id = new.workspace_id)
       and not coalesce((select q.verdict = 'approve' and q.content_hash = content_hash(new.data, new.platform) from qa_results q where q.content_id = new.id order by q.id desc limit 1), false) then
      raise exception 'Run the AI check first. It must pass for the current wording.' using errcode = 'ORB05';
    end if;
  end if;
  return new;
end $$;
