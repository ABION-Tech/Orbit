-- Every AI action is a row: who asked, what kind, status, provider, tokens. Only these two functions can write it.
alter table workspaces add column if not exists ai_monthly_token_cap integer not null default 200000 check (ai_monthly_token_cap >= 0);

create table if not exists ai_tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  created_by uuid not null,
  kind text not null check (kind in ('week_plan','qa')),
  status text not null default 'running' check (status in ('running','done','failed')),
  provider text, model text,
  tokens_in integer check (tokens_in >= 0), tokens_out integer check (tokens_out >= 0),
  tokens_estimated boolean not null default false,
  error text, summary jsonb,
  created_at timestamptz not null default now(), finished_at timestamptz
);
create index if not exists ai_tasks_ws_created on ai_tasks (workspace_id, created_at desc);
alter table ai_tasks enable row level security; alter table ai_tasks force row level security;
drop policy if exists at_select on ai_tasks; create policy at_select on ai_tasks for select using (is_member(workspace_id));
grant select on ai_tasks to authenticated;      -- no direct insert or update: start_ai_task / finish_ai_task only

-- Start: owner/admin/editor only, outsiders see "not found", refuses when this month's tokens (plus a reserve for tasks still running) reach the cap.
create or replace function start_ai_task(p_ws uuid, p_kind text) returns uuid language plpgsql security definer set search_path = public as $$
declare used bigint; running int; cap int; tid uuid;
begin
  if not is_member(p_ws) then raise exception 'Not found' using errcode = 'ORB03'; end if;
  if not has_role(p_ws, array['owner','admin','editor']) then raise exception 'Your role cannot run AI tasks' using errcode = '42501'; end if;
  select ai_monthly_token_cap into cap from workspaces where id = p_ws for update;      -- serialises starts for one workspace
  update ai_tasks set status = 'failed', error = 'No result was recorded (timed out)', finished_at = now() where workspace_id = p_ws and status = 'running' and created_at < now() - interval '10 minutes';
  select coalesce(sum(coalesce(tokens_in,0) + coalesce(tokens_out,0)), 0) into used from ai_tasks where workspace_id = p_ws and created_at >= date_trunc('month', now());
  select count(*) into running from ai_tasks where workspace_id = p_ws and status = 'running';
  if used + running * 8000 >= cap then raise exception 'This workspace has used its monthly AI allowance' using errcode = 'ORB01'; end if;
  insert into ai_tasks (workspace_id, created_by, kind) values (p_ws, auth.uid(), p_kind) returning id into tid;
  return tid;
end $$;

-- Finish: once, by the person who started it.
create or replace function finish_ai_task(p_id uuid, p_status text, p_provider text, p_model text, p_in int, p_out int, p_est boolean, p_error text, p_summary jsonb) returns void language plpgsql security definer set search_path = public as $$
begin
  if p_status not in ('done','failed') then raise exception 'Invalid status' using errcode = '23514'; end if;
  update ai_tasks set status = p_status, provider = left(p_provider, 40), model = left(p_model, 120), tokens_in = p_in, tokens_out = p_out, tokens_estimated = coalesce(p_est, false),
    error = left(p_error, 300), summary = p_summary, finished_at = now()
  where id = p_id and created_by = auth.uid() and status = 'running';
  if not found then raise exception 'Not found' using errcode = 'ORB03'; end if;
end $$;
revoke all on function start_ai_task(uuid, text), finish_ai_task(uuid, text, text, text, int, int, boolean, text, jsonb) from public;
grant execute on function start_ai_task(uuid, text), finish_ai_task(uuid, text, text, text, int, int, boolean, text, jsonb) to authenticated;
