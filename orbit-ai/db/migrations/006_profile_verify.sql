-- ORBIT 006: an owner or admin verifies one version of the profile. Only a verified version reaches the AI; any edit cancels it.
alter table business_profiles add column if not exists verified_version int;
grant update (verified_version) on business_profiles to authenticated;
create or replace function bp_verify_guard() returns trigger language plpgsql as $$
begin
  if new.data is distinct from old.data then new.verified_version := null;
  elsif new.verified_version is distinct from old.verified_version then
    if not has_role(new.workspace_id, array['owner','admin']) then raise exception 'only an owner or admin can verify' using errcode = '42501'; end if;
    if new.verified_version is not null and new.verified_version <> new.version then raise exception 'stale version' using errcode = '42501'; end if;
  end if;
  return new;
end $$;
drop trigger if exists bp_verify_t on business_profiles; create trigger bp_verify_t before update on business_profiles for each row execute function bp_verify_guard();
