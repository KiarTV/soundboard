-- Shared sound library: profiles with admin approval, sounds, private storage, realtime.
-- Applied through the Supabase MCP (ADR 0003); this file is the record of it.

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  discord_name text not null,
  avatar_url text,
  role text not null default 'member' check (role in ('admin', 'member')),
  approved boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.sounds (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 40),
  tags text[] not null default '{}',
  uploader uuid not null references public.profiles (id) on delete cascade,
  storage_path text not null unique,
  file_hash text not null unique,
  duration_ms int not null check (duration_ms between 1 and 15000),
  size_bytes int not null check (size_bytes between 1 and 2000000),
  gain_db real not null default 0,
  created_at timestamptz not null default now()
);
create index sounds_uploader_idx on public.sounds (uploader);

create function public.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and approved)
$$;

create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and role = 'admin')
$$;

-- Every new login gets a profile, unapproved. Names come from Discord's metadata.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, discord_name, avatar_url)
  values (
    new.id,
    left(coalesce(
      new.raw_user_meta_data -> 'custom_claims' ->> 'global_name',
      new.raw_user_meta_data ->> 'full_name',
      new.raw_user_meta_data ->> 'name',
      'Unknown'
    ), 64),
    new.raw_user_meta_data ->> 'avatar_url'
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Only the admin may change approval or roles; everyone else may only edit their name/avatar.
create function public.guard_profile_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (new.approved is distinct from old.approved or new.role is distinct from old.role)
     and not public.is_admin() then
    raise exception 'only the admin can change approval or roles';
  end if;
  return new;
end;
$$;

create trigger guard_profile_update
  before update on public.profiles
  for each row execute function public.guard_profile_update();

alter table public.profiles enable row level security;
alter table public.sounds enable row level security;

revoke all on public.profiles, public.sounds from anon;
revoke insert, update on public.profiles from authenticated;
grant update (discord_name, avatar_url, approved, role) on public.profiles to authenticated;
revoke update on public.sounds from authenticated;
grant update (name, tags) on public.sounds to authenticated;

-- profiles: members read all; everyone reads their own row (for the waiting screen).
create policy "members and self read profiles" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or (select public.is_member()));
create policy "own profile or admin updates" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()) or (select public.is_admin()))
  with check (id = (select auth.uid()) or (select public.is_admin()));
create policy "admin deletes profiles" on public.profiles
  for delete to authenticated
  using ((select public.is_admin()));

-- sounds
create policy "members read sounds" on public.sounds
  for select to authenticated
  using ((select public.is_member()));
create policy "members add own sounds" on public.sounds
  for insert to authenticated
  with check (
    (select public.is_member())
    and uploader = (select auth.uid())
    and storage_path like (select auth.uid())::text || '/%'
  );
create policy "uploader or admin edits sounds" on public.sounds
  for update to authenticated
  using ((select public.is_member()) and (uploader = (select auth.uid()) or (select public.is_admin())))
  with check ((select public.is_member()) and (uploader = (select auth.uid()) or (select public.is_admin())));
create policy "uploader or admin deletes sounds" on public.sounds
  for delete to authenticated
  using ((select public.is_member()) and (uploader = (select auth.uid()) or (select public.is_admin())));

-- Private bucket; files live under <uploader id>/.
insert into storage.buckets (id, name, public, file_size_limit)
values ('sounds', 'sounds', false, 2000000);

create policy "members read sound files" on storage.objects
  for select to authenticated
  using (bucket_id = 'sounds' and (select public.is_member()));
create policy "members upload into own folder" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'sounds'
    and (select public.is_member())
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy "owner or admin deletes sound files" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'sounds'
    and (select public.is_member())
    and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_admin()))
  );

alter publication supabase_realtime add table public.sounds;
