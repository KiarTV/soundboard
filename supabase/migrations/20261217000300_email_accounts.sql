-- Email accounts (code by mail) replace Discord. Any signed-in user reads the library; only
-- approved users upload (ADR 0005). Profiles hold the email, so only the user and the admin see them.

alter table public.profiles rename column discord_name to email;
alter table public.profiles drop column avatar_url;
-- `approved` now means "may upload".
alter function public.is_member() rename to can_upload;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email) values (new.id, coalesce(new.email, ''));
  return new;
end;
$$;

-- Users have nothing of their own to edit any more; only the admin changes approval and roles.
revoke update on public.profiles from authenticated;
grant update (approved, role) on public.profiles to authenticated;

drop policy "members and self read profiles" on public.profiles;
create policy "self or admin reads profiles" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or (select public.is_admin()));
drop policy "own profile or admin updates" on public.profiles;
create policy "admin updates profiles" on public.profiles
  for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy "members read sounds" on public.sounds;
create policy "signed-in users read sounds" on public.sounds
  for select to authenticated
  using (true);
alter policy "members add own sounds" on public.sounds rename to "uploaders add own sounds";

drop policy "members read sound files" on storage.objects;
create policy "signed-in users read sound files" on storage.objects
  for select to authenticated
  using (bucket_id = 'sounds');
-- "members upload into own folder" keeps its name: only the owner of storage.objects may rename it.
