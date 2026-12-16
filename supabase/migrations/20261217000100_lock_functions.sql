-- The signup trigger is never called through the API; the membership checks only by
-- signed-in users (policies run them as the caller, and they only reveal the caller's own status).
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.is_member(), public.is_admin() from public, anon;
grant execute on function public.is_member(), public.is_admin() to authenticated;
