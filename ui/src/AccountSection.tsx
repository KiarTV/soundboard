import { useEffect, useState } from "react";
import type { Account } from "./Gate";
import { supabase, type Profile } from "./supabase";

/** Settings: who is logged in, and for the admin, who may use the board. */
export function AccountSection({ account }: { account: Account }) {
  const { profile } = account;
  const isAdmin = profile.role === "admin";
  const [friends, setFriends] = useState<Profile[]>([]);
  const [error, setError] = useState<string | null>(null);

  function load() {
    supabase
      .from("profiles")
      .select("id, discord_name, avatar_url, role, approved")
      .order("approved")
      .order("discord_name")
      .then(({ data, error }) => {
        if (error) setError(error.message);
        else setFriends(data.filter((p) => p.id !== profile.id));
      });
  }

  useEffect(() => {
    if (isAdmin) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin]);

  async function setApproved(p: Profile, approved: boolean) {
    const { error } = await supabase
      .from("profiles")
      .update({ approved })
      .eq("id", p.id);
    if (error) setError(error.message);
    else load();
  }

  return (
    <>
      <section>
        <h3>Account</h3>
        <p className="muted">
          Logged in with Discord as {profile.discord_name}.
        </p>
        <div className="row">
          <button
            type="button"
            className="btn"
            onClick={() => supabase.auth.signOut()}
          >
            Log out
          </button>
        </div>
      </section>
      {isAdmin && (
        <section>
          <h3>Friends</h3>
          {friends.length === 0 && (
            <p className="muted">
              Nobody else has logged in yet. Friends show up here after their
              first login.
            </p>
          )}
          {friends.map((p) => (
            <div key={p.id} className="hotkey-row">
              <span>
                {p.discord_name}
                {!p.approved && <span className="muted"> (waiting)</span>}
              </span>
              <button
                type="button"
                className={p.approved ? "btn small" : "btn small primary"}
                onClick={() => setApproved(p, !p.approved)}
              >
                {p.approved ? "Remove access" : "Approve"}
              </button>
            </div>
          ))}
          {error && <p role="alert">{error}</p>}
        </section>
      )}
    </>
  );
}
