-- ORBIT 007: one growth plan per workspace. Owner, admin and editor write a draft; only owner or admin approve it.
alter table ai_tasks drop constraint if exists ai_tasks_kind_check;
alter table ai_tasks add constraint ai_tasks_kind_check check (kind in ('week_plan','qa','growth_plan'));
create table if not exists growth_plans (
  workspace_id uuid primary key references workspaces(id) on delete cascade,
  data jsonb not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 60000),
  status text not null default 'draft' check (status in ('draft','approved')),
  version int not null default 1
);
alter table growth_plans enable row level security; alter table growth_plans force row level security;
drop policy if exists gp_select on growth_plans; create policy gp_select on growth_plans for select using (is_member(workspace_id));
drop policy if exists gp_insert on growth_plans; create policy gp_insert on growth_plans for insert with check (has_role(workspace_id, array['owner','admin','editor']) and status = 'draft');
drop policy if exists gp_update on growth_plans; create policy gp_update on growth_plans for update using (has_role(workspace_id, array['owner','admin','editor'])) with check (has_role(workspace_id, array['owner','admin','editor']));
create or replace function gp_guard() returns trigger language plpgsql as $$
begin
  if new.data is distinct from old.data then new.status := 'draft'; new.version := old.version + 1;
  elsif new.status = 'approved' and old.status <> 'approved' and not has_role(new.workspace_id, array['owner','admin']) then
    raise exception 'only an owner or admin can approve' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists gp_guard_t on growth_plans; create trigger gp_guard_t before update on growth_plans for each row execute function gp_guard();
revoke all on growth_plans from authenticated;
grant select on growth_plans to authenticated;
grant insert (workspace_id, data) on growth_plans to authenticated;
grant update (data, status) on growth_plans to authenticated;
