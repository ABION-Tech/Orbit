-- ORBIT 001: workspaces, members, roles, knowledge records, content items with an append-only event trail.
-- Every table is workspace-scoped and protected by row-level security. Works on Supabase and on plain Postgres
-- (plain Postgres: run db/local/bootstrap.sql first).
create extension if not exists pgcrypto;

create table if not exists workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 120),
  created_by uuid not null,
  created_at timestamptz not null default now()
);
create table if not exists members (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  user_id uuid not null,
  role text not null check (role in ('owner','admin','editor','viewer')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create table if not exists knowledge_records (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  kind text not null check (kind in ('business','audience','competitor','offer','brand','claim','other')),
  body text not null check (length(trim(body)) between 1 and 4000),
  source text not null default '' check (length(source) <= 500),     -- where this came from (url, "client said", ...)
  source_date date,
  verification text not null default 'unverified' check (verification in ('unverified','assumption','verified')),
  created_by uuid not null,
  created_at timestamptz not null default now()
);
create table if not exists content_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  platform text not null check (platform in ('instagram','facebook','tiktok','linkedin','whatsapp','x','youtube')),
  status text not null default 'draft' check (status in ('draft','pending_approval','approved','scheduled','publishing','posted','failed','archived')),
  data jsonb not null default '{}'::jsonb,
  platform_post_id text,                    -- set only by a publisher after the platform returns an id
  version int not null default 1,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists content_events (
  id bigserial primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  content_id uuid not null references content_items(id) on delete cascade,
  actor uuid not null,
  from_status text,
  to_status text not null,
  note text not null default '',
  at timestamptz not null default now()
);
create index if not exists members_user on members(user_id);
create index if not exists knowledge_ws on knowledge_records(workspace_id);
create index if not exists content_ws on content_items(workspace_id, status);
create index if not exists events_content on content_events(content_id);

-- helpers (security definer so policies on `members` do not recurse)
create or replace function is_member(ws uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from members where workspace_id = ws and user_id = auth.uid()) $$;
create or replace function has_role(ws uuid, roles text[]) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from members where workspace_id = ws and user_id = auth.uid() and role = any(roles)) $$;

create or replace function create_workspace(p_name text) returns uuid language plpgsql security definer set search_path = public as $$
declare w uuid;
begin
  if auth.uid() is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  insert into workspaces(name, created_by) values (p_name, auth.uid()) returning id into w;
  insert into members(workspace_id, user_id, role) values (w, auth.uid(), 'owner');
  return w;
end $$;

-- guard: approval needs owner/admin; "posted" needs real platform evidence; events are append-only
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
  end if;
  return new;
end $$;
drop trigger if exists content_guard_t on content_items;
create trigger content_guard_t before update on content_items for each row execute function content_guard();

create or replace function block_change() returns trigger language plpgsql as $$
begin raise exception '% is append-only', tg_table_name using errcode = '42501'; end $$;
drop trigger if exists events_append_only on content_events;
create trigger events_append_only before update or delete on content_events for each row execute function block_change();

-- row-level security
alter table workspaces enable row level security;       alter table workspaces force row level security;
alter table members enable row level security;           alter table members force row level security;
alter table knowledge_records enable row level security; alter table knowledge_records force row level security;
alter table content_items enable row level security;     alter table content_items force row level security;
alter table content_events enable row level security;    alter table content_events force row level security;

drop policy if exists ws_select on workspaces;   create policy ws_select on workspaces for select using (is_member(id));
drop policy if exists ws_update on workspaces;   create policy ws_update on workspaces for update using (has_role(id, array['owner'])) with check (has_role(id, array['owner']));
drop policy if exists mem_select on members;     create policy mem_select on members for select using (is_member(workspace_id));
drop policy if exists mem_write on members;      create policy mem_write on members for all using (has_role(workspace_id, array['owner'])) with check (has_role(workspace_id, array['owner']));
drop policy if exists kr_select on knowledge_records; create policy kr_select on knowledge_records for select using (is_member(workspace_id));
drop policy if exists kr_insert on knowledge_records; create policy kr_insert on knowledge_records for insert with check (has_role(workspace_id, array['owner','admin','editor']) and created_by = auth.uid() and verification <> 'verified');
drop policy if exists kr_update on knowledge_records; create policy kr_update on knowledge_records for update using (has_role(workspace_id, array['owner','admin'])) with check (has_role(workspace_id, array['owner','admin']));
drop policy if exists ci_select on content_items; create policy ci_select on content_items for select using (is_member(workspace_id));
drop policy if exists ci_insert on content_items; create policy ci_insert on content_items for insert with check (has_role(workspace_id, array['owner','admin','editor']) and created_by = auth.uid() and status = 'draft' and platform_post_id is null);
drop policy if exists ci_update on content_items; create policy ci_update on content_items for update using (has_role(workspace_id, array['owner','admin','editor'])) with check (has_role(workspace_id, array['owner','admin','editor']));
drop policy if exists ce_select on content_events; create policy ce_select on content_events for select using (is_member(workspace_id));
drop policy if exists ce_insert on content_events; create policy ce_insert on content_events for insert with check (has_role(workspace_id, array['owner','admin','editor']) and actor = auth.uid());

grant usage on schema public to authenticated;
grant select on workspaces, members, knowledge_records, content_items, content_events to authenticated;
grant update on workspaces to authenticated;
grant insert, update, delete on members to authenticated;
grant insert, update on knowledge_records to authenticated;
grant insert (workspace_id, platform, data, created_by) on content_items to authenticated;   -- status starts as draft
grant update (platform, status, data, version) on content_items to authenticated;          -- never platform_post_id: only a publisher with a privileged connection may set it
grant insert on content_events to authenticated;
grant usage on sequence content_events_id_seq to authenticated;
grant execute on function create_workspace(text), is_member(uuid), has_role(uuid, text[]) to authenticated;
