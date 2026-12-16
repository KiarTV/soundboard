-- Only guard API users; the SQL editor and migrations (postgres role) may set the first admin.
create or replace function public.guard_profile_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (new.approved is distinct from old.approved or new.role is distinct from old.role)
     and current_user in ('anon', 'authenticated')
     and not public.is_admin() then
    raise exception 'only the admin can change approval or roles';
  end if;
  return new;
end;
$$;
