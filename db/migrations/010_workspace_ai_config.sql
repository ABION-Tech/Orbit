-- Workspace AI provider settings. API keys are encrypted by the application before insertion.
-- No direct table grants or authenticated policies: only the server's publisher connection can read/write ciphertext.
create table if not exists workspace_ai_config (
  workspace_id uuid primary key references workspaces(id) on delete cascade,
  provider text not null check (provider in ('nvidia','openai','anthropic','custom')),
  model text not null check (length(trim(model)) between 1 and 160),
  base_url text not null default '' check (length(base_url) <= 500),
  api_key_enc text not null check (length(api_key_enc) <= 12000),
  enabled boolean not null default true,
  updated_by uuid not null,
  updated_at timestamptz not null default now()
);
alter table workspace_ai_config enable row level security;
alter table workspace_ai_config force row level security;
revoke all on workspace_ai_config from anon, authenticated;
