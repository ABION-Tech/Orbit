-- ORBIT 005: one business profile per workspace, saved on the server.
-- Members read it; owner, admin and editor write it. Each save bumps `version`, and the API refuses a save made from an out-of-date copy.
create table if not exists business_profiles (
  workspace_id uuid primary key references workspaces(id) on delete cascade,
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 20000),
  version int not null default 1,
  updated_by uuid not null,
  updated_at timestamptz not null default now()
);
alter table business_profiles enable row level security; alter table business_profiles force row level security;
drop policy if exists bp_select on business_profiles; create policy bp_select on business_profiles for select using (is_member(workspace_id));
drop policy if exists bp_insert on business_profiles; create policy bp_insert on business_profiles for insert with check (has_role(workspace_id, array['owner','admin','editor']) and updated_by = auth.uid() and version = 1);
drop policy if exists bp_update on business_profiles; create policy bp_update on business_profiles for update using (has_role(workspace_id, array['owner','admin','editor'])) with check (has_role(workspace_id, array['owner','admin','editor']) and updated_by = auth.uid());
create or replace function bp_touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); if new.workspace_id <> old.workspace_id then raise exception 'workspace cannot change' using errcode = '42501'; end if; return new; end $$;
drop trigger if exists bp_touch_t on business_profiles; create trigger bp_touch_t before update on business_profiles for each row execute function bp_touch();
revoke all on business_profiles from authenticated;
grant select on business_profiles to authenticated;
grant insert (workspace_id, data, updated_by) on business_profiles to authenticated;
grant update (data, version, updated_by) on business_profiles to authenticated;
