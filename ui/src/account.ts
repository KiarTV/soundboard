import { useCallback, useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase, type Profile } from "./supabase";

/** A signed-in user. `profile` is null while it loads. */
export type Account = {
  session: Session;
  profile: Profile | null;
  /** Loads the profile again, e.g. to see whether uploads were allowed meanwhile. */
  reloadProfile: () => void;
};

function fetchProfile(id: string) {
  return supabase
    .from("profiles")
    .select("id, email, role, approved")
    .eq("id", id)
    .maybeSingle<Profile>();
}

/** The signed-in account, null when signed out, undefined until the stored session is read. */
export function useAccount(): Account | null | undefined {
  const [session, setSession] = useState<Session | null | undefined>();
  const [profile, setProfile] = useState<Profile | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, s) =>
      setSession(s),
    );
    return () => data.subscription.unsubscribe();
  }, []);

  const userId = session?.user.id;
  const reloadProfile = useCallback(() => {
    if (userId) fetchProfile(userId).then(({ data }) => setProfile(data));
  }, [userId]);
  // Only when the user changes; token refreshes must not reload the profile.
  useEffect(reloadProfile, [reloadProfile]);

  if (!session) return session;
  // A profile left over from a previous account does not count.
  const current = profile?.id === session.user.id ? profile : null;
  return { session, profile: current, reloadProfile };
}
