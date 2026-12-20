-- Each user's own trim of a library sound: the part that plays for them, on every PC.
-- Any signed-in user may trim (everyone reads the library, ADR 0005).
-- Applied through the Supabase MCP; this file is the record of it.

create table public.trims (
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  sound_id uuid not null references public.sounds (id) on delete cascade,
  start_ms int not null check (start_ms >= 0),
  end_ms int not null check (end_ms <= 15000),
  primary key (user_id, sound_id),
  check (end_ms > start_ms)
);
create index trims_sound_idx on public.trims (sound_id);

alter table public.trims enable row level security;
revoke all on public.trims from anon;

create policy "own trims" on public.trims
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

alter publication supabase_realtime add table public.trims;
