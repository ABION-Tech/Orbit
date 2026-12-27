-- Optional Nexus connection for Orbit. Orbit remains independently usable.
-- All tables are server-managed; no browser role receives direct access.
create table if not exists nexus_integration_nonces (
  nonce text primary key,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists nexus_integration_nonces_expiry_idx on nexus_integration_nonces(expires_at);

create table if not exists nexus_link_intents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  created_by uuid not null,
  return_url text not null,
  request_hash text not null,
  status text not null default 'pending' check (status in ('pending','confirmed','expired','revoked')),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists nexus_link_intents_workspace_idx on nexus_link_intents(workspace_id, created_at desc);
create index if not exists nexus_link_intents_expiry_idx on nexus_link_intents(expires_at) where status = 'pending';

create table if not exists nexus_user_links (
  id uuid primary key default gen_random_uuid(),
  link_intent_id uuid not null unique references nexus_link_intents(id),
  orbit_user_id uuid not null,
  nexus_user_ref text not null,
  approval_id text not null unique,
  status text not null default 'active' check (status in ('active','revoked')),
  linked_at timestamptz not null default now(),
  revoked_at timestamptz
);
create unique index if not exists nexus_user_links_active_pair_idx
  on nexus_user_links(orbit_user_id, nexus_user_ref) where status = 'active';
create unique index if not exists nexus_user_links_active_orbit_idx
  on nexus_user_links(orbit_user_id) where status = 'active';
create unique index if not exists nexus_user_links_active_nexus_idx
  on nexus_user_links(nexus_user_ref) where status = 'active';

revoke all on nexus_integration_nonces, nexus_link_intents, nexus_user_links from public, anon, authenticated;
