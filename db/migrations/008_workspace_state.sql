-- ORBIT 008: working data that used to live in one browser. A shared scratch store, NOT an audit log and NOT what authorises publishing.
create table if not exists workspace_state (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  key text not null check (key in ('ap','log','mode','st','sm','xl','cha','inb','out','aif','up')),
  data jsonb not null check (pg_column_size(data) < 200000),
  version int not null default 1,
  primary key (workspace_id, key)
);
alter table workspace_state enable row level security; alter table workspace_state force row level security;
create or replace function ws_can_write(w uuid, k text) returns boolean language sql stable as $$
  select has_role(w, case when k in ('mode','st') then array['owner','admin'] else array['owner','admin','editor'] end) $$;
drop policy if exists wss_select on workspace_state; create policy wss_select on workspace_state for select using (is_member(workspace_id));
drop policy if exists wss_insert on workspace_state; create policy wss_insert on workspace_state for insert with check (ws_can_write(workspace_id, key));
drop policy if exists wss_update on workspace_state; create policy wss_update on workspace_state for update using (ws_can_write(workspace_id, key)) with check (ws_can_write(workspace_id, key));
revoke all on workspace_state from authenticated;
grant select, insert on workspace_state to authenticated;
grant update (data, version) on workspace_state to authenticated;
