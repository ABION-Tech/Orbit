-- ORBIT 004: team invites and member management.
-- An owner or admin creates an invite for one email address and gets a secret link token (shown once, stored only as a hash).
-- The invited person signs in and accepts it: the token must match AND the email in their verified sign-in token must match the invite.
-- Works on Supabase and plain Postgres (no pgcrypto functions are needed here).

alter table members add column if not exists email text;           -- recorded from the person's sign-in token when they join or create the workspace

-- email from the caller's sign-in token (Supabase puts it in the JWT claims)
create or replace function jwt_email() returns text language sql stable as
$$ select nullif(lower(trim(coalesce(current_setting('request.jwt.claims', true), '{}')::json->>'email')), '') $$;
grant execute on function jwt_email() to authenticated;

create or replace function create_workspace(p_name text) returns uuid language plpgsql security definer set search_path = public as $$
declare w uuid;
begin
  if auth.uid() is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  insert into workspaces(name, created_by) values (p_name, auth.uid()) returning id into w;
  insert into members(workspace_id, user_id, role, email) values (w, auth.uid(), 'owner', jwt_email());
  return w;
end $$;

-- The owner is fixed: there is exactly one, and the role cannot be granted, changed or removed through the app.
create or replace function members_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.role = 'owner' and exists (select 1 from members where workspace_id = new.workspace_id and role = 'owner') then raise exception 'A workspace has one owner' using errcode = 'ORB06'; end if;
    return new;
  elsif tg_op = 'UPDATE' then
    if new.workspace_id <> old.workspace_id or new.user_id <> old.user_id then raise exception 'A member cannot be moved' using errcode = 'ORB06'; end if;
    if new.role is distinct from old.role and (old.role = 'owner' or new.role = 'owner') then raise exception 'The owner role cannot be changed' using errcode = 'ORB06'; end if;
    return new;
  else
    if old.role = 'owner' and exists (select 1 from workspaces where id = old.workspace_id) then raise exception 'The owner cannot be removed' using errcode = 'ORB06'; end if;
    return old;
  end if;
end $$;
drop trigger if exists members_guard_t on members;
create trigger members_guard_t before insert or update or delete on members for each row execute function members_guard();

-- anyone except the owner may leave a workspace
drop policy if exists mem_leave on members; create policy mem_leave on members for delete using (user_id = auth.uid() and role <> 'owner');

create table if not exists invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  email text not null check (length(email) between 3 and 254),
  role text not null check (role in ('admin','editor','viewer')),
  token_hash text not null unique,
  invited_by uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_by uuid,
  accepted_at timestamptz,
  revoked_at timestamptz
);
create index if not exists invites_ws on invites(workspace_id, created_at desc);
alter table invites enable row level security; alter table invites force row level security;
drop policy if exists inv_select on invites; create policy inv_select on invites for select using (has_role(workspace_id, array['owner','admin']));
drop policy if exists inv_revoke on invites; create policy inv_revoke on invites for update
  using (has_role(workspace_id, array['owner']) or (has_role(workspace_id, array['admin']) and role in ('editor','viewer')))
  with check (has_role(workspace_id, array['owner']) or (has_role(workspace_id, array['admin']) and role in ('editor','viewer')));
revoke all on invites from authenticated;
grant select (id, workspace_id, email, role, invited_by, created_at, expires_at, accepted_by, accepted_at, revoked_at) on invites to authenticated;   -- never token_hash
grant update (revoked_at) on invites to authenticated;
grant select (user_id, workspace_id, role, email, created_at) on members to authenticated;

-- Creates an invite and returns its secret token once. Owner may invite admin, editor or viewer; an admin may invite editor or viewer.
create or replace function create_invite(p_ws uuid, p_email text, p_role text) returns jsonb language plpgsql security definer set search_path = public as $$
declare e text := lower(trim(coalesce(p_email, ''))); tok text; i uuid;
begin
  if not has_role(p_ws, array['owner','admin']) then
    if is_member(p_ws) then raise exception 'Only an owner or admin can invite people' using errcode = '42501'; end if;
    raise exception 'Not found' using errcode = 'ORB03';
  end if;
  if p_role not in ('admin','editor','viewer') then raise exception 'Invalid role' using errcode = '23514'; end if;
  if p_role = 'admin' and not has_role(p_ws, array['owner']) then raise exception 'Only the owner can invite an administrator' using errcode = '42501'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(e) > 254 then raise exception 'Invalid email' using errcode = '23514'; end if;
  if exists (select 1 from members where workspace_id = p_ws and lower(email) = e) then raise exception 'Already a member' using errcode = '23505'; end if;
  if exists (select 1 from invites where workspace_id = p_ws and lower(email) = e and accepted_at is null and revoked_at is null and expires_at > now()) then raise exception 'An invite for this email is already pending' using errcode = '23505'; end if;
  if (select count(*) from invites where workspace_id = p_ws and accepted_at is null and revoked_at is null and expires_at > now()) >= 20 then raise exception 'Too many pending invites. Revoke some first.' using errcode = 'ORB08'; end if;
  tok := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into invites(workspace_id, email, role, token_hash, invited_by) values (p_ws, e, p_role, encode(sha256(convert_to(tok, 'UTF8')), 'hex'), auth.uid()) returning id into i;
  return jsonb_build_object('id', i, 'token', tok, 'email', e, 'role', p_role);
end $$;

-- Accepts an invite for the signed-in person. The token must match and the sign-in email must equal the invited email.
-- Every failure looks the same (ORB07) so the token cannot be probed.
create or replace function accept_invite(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare inv invites%rowtype; me text := jwt_email();
begin
  if auth.uid() is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select * into inv from invites where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') for update;
  if not found or inv.accepted_at is not null or inv.revoked_at is not null or inv.expires_at <= now() or me is null or lower(inv.email) <> me then
    raise exception 'This invite is not valid for this account, or it has expired' using errcode = 'ORB07';
  end if;
  if exists (select 1 from members where workspace_id = inv.workspace_id and user_id = auth.uid()) then raise exception 'Already a member' using errcode = '23505'; end if;
  insert into members(workspace_id, user_id, role, email) values (inv.workspace_id, auth.uid(), inv.role, me);
  update invites set accepted_at = now(), accepted_by = auth.uid() where id = inv.id;
  return jsonb_build_object('workspace_id', inv.workspace_id, 'role', inv.role);
end $$;

revoke all on function create_invite(uuid, text, text), accept_invite(text) from public;
grant execute on function create_invite(uuid, text, text), accept_invite(text) to authenticated;
