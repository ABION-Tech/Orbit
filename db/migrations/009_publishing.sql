-- ORBIT 008: publishing.
-- 1. channel_connections: one platform credential per workspace and platform, stored ENCRYPTED (the key lives only on the
--    server). Signed-in users can read who is connected, never the credential, and cannot write the table at all.
--    Only the server's own privileged connection (the role that ran the migrations) writes it.
-- 2. The database itself now decides who may publish: only that privileged connection can set the statuses
--    publishing / posted / failed or a platform_post_id. A signed-in user cannot, whatever the API does.
-- 3. A post is posted if and only if it has a platform post id, and that id can never be changed or reused.

create table if not exists channel_connections (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  platform text not null check (platform in ('instagram','facebook','tiktok','linkedin','whatsapp','x','youtube')),
  account_id text not null check (length(account_id) between 1 and 100),
  account_name text not null default '' check (length(account_name) <= 200),
  secret_enc text not null,                                   -- AES-256-GCM sealed by the server; bound to workspace and platform
  status text not null default 'connected' check (status in ('connected','failed')),
  verified_at timestamptz not null default now(),
  connected_by uuid not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, platform)
);
alter table channel_connections enable row level security; alter table channel_connections force row level security;
drop policy if exists cc_select on channel_connections;
create policy cc_select on channel_connections for select using (is_member(workspace_id));
revoke all on channel_connections from authenticated;
grant select (workspace_id, platform, account_id, account_name, status, verified_at, connected_by, created_at) on channel_connections to authenticated;   -- never secret_enc
do $$ begin if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on channel_connections from anon'; end if; end $$;

-- Make the column-level grants on content_items real even where the platform grants table-wide rights by default.
revoke insert, update on content_items from authenticated;
grant insert (workspace_id, platform, data, created_by) on content_items to authenticated;
grant update (platform, status, data, version) on content_items to authenticated;

-- One platform post id can belong to one post only.
create unique index if not exists content_platform_post_uq on content_items (workspace_id, platform, platform_post_id) where platform_post_id is not null;
alter table content_items drop constraint if exists content_posted_has_id;
alter table content_items add constraint content_posted_has_id check ((status = 'posted') = (platform_post_id is not null));

create or replace function content_guard() returns trigger language plpgsql as $$
declare publisher boolean := current_user not in ('authenticated', 'anon');     -- signed-in requests run as `authenticated`; the server's publisher path does not
begin
  new.updated_at := now();
  if new.workspace_id <> old.workspace_id then raise exception 'workspace cannot change' using errcode = '42501'; end if;
  if new.platform_post_id is distinct from old.platform_post_id then
    if not publisher then raise exception 'Only a publisher can record a platform post id' using errcode = '42501'; end if;
    if old.platform_post_id is not null then raise exception 'A platform post id cannot be changed' using errcode = '23514'; end if;
  end if;
  if new.status is distinct from old.status then
    if new.status in ('publishing','posted','failed') and not publisher then
      raise exception 'Only a publisher can set this status' using errcode = '42501';
    end if;
    if new.status = 'publishing' and old.status not in ('approved','scheduled') then raise exception 'Only an approved or scheduled post can be published' using errcode = '23514'; end if;
    if new.status in ('posted','failed') and old.status <> 'publishing' then raise exception 'A post must be publishing before it is posted or failed' using errcode = '23514'; end if;
    if old.status = 'posted' then raise exception 'A posted post cannot change status' using errcode = '23514'; end if;
    if old.status = 'publishing' and new.status not in ('posted','failed') then raise exception 'A publishing post can only become posted or failed' using errcode = '23514'; end if;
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
