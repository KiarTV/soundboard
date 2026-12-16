import { useCallback, useEffect, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import type { Session } from "@supabase/supabase-js";
import { api } from "./api";
import { REDIRECT_URL, SUPABASE_URL, supabase, type Profile } from "./supabase";

export type Account = { session: Session; profile: Profile };

function fetchProfile(id: string) {
  return supabase
    .from("profiles")
    .select("id, discord_name, avatar_url, role, approved")
    .eq("id", id)
    .maybeSingle<Profile>();
}

/** Shows the board only to approved friends: login, then waiting for Kiar's approval. */
export function Gate({ children }: { children: (a: Account) => ReactNode }) {
  const [session, setSession] = useState<Session | null | undefined>();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, s) =>
      setSession(s),
    );
    // The browser sends soundboard://auth?code=… back here after the Discord login.
    const stop = listen<string>("auth-redirect", async (e) => {
      const code = new URL(e.payload).searchParams.get("code");
      if (!code) return setError("The login was cancelled.");
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      setBusy(false);
      setError(error ? `Login failed: ${error.message}` : null);
    });
    return () => {
      data.subscription.unsubscribe();
      stop.then((f) => f());
    };
  }, []);

  const userId = session?.user.id;

  const loadProfile = useCallback(async () => {
    if (!userId) return;
    const { data, error } = await fetchProfile(userId);
    if (error) setError(`Could not load your account: ${error.message}`);
    setProfile(data);
  }, [userId]);

  // Only when the user changes; token refreshes must not reload the profile.
  useEffect(() => {
    if (userId) fetchProfile(userId).then(({ data }) => setProfile(data));
  }, [userId]);

  async function login() {
    setError(null);
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: "discord",
      options: { redirectTo: REDIRECT_URL, skipBrowserRedirect: true },
    });
    if (error || !data.url) return setError(`Login failed: ${error?.message}`);
    setBusy(true);
    await api.openLogin(data.url, SUPABASE_URL).catch((e) => {
      setBusy(false);
      setError(String(e));
    });
  }

  if (session === undefined) return <div className="app" />;

  if (!session) {
    return (
      <div className="app">
        <div className="empty">
          <h1>Soundboard</h1>
          <p>Log in with Discord to see the shared sounds.</p>
          <div className="row">
            <button type="button" className="btn primary" onClick={login}>
              {busy ? "Waiting for the browser…" : "Log in with Discord"}
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
        </div>
      </div>
    );
  }

  // A profile left over from a previous login does not count.
  const current = profile?.id === session.user.id ? profile : null;
  if (!current?.approved) {
    return (
      <div className="app">
        <div className="empty">
          <h1>Waiting for approval</h1>
          <p>
            {current
              ? `You're logged in as ${current.discord_name}. Kiar needs to approve you before you can see the sounds.`
              : "Loading your account…"}
          </p>
          <div className="row">
            <button type="button" className="btn primary" onClick={loadProfile}>
              Check again
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => supabase.auth.signOut()}
            >
              Log out
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
        </div>
      </div>
    );
  }

  return children({ session, profile: current });
}
