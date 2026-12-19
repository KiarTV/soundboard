import { useEffect, useState } from "react";
import type { Account } from "./account";
import { supabase, type Profile } from "./supabase";

/** Settings: sign in by email code, or who is signed in and, for the admin, who may upload. */
export function AccountSection({ account }: { account: Account | null }) {
  return account ? <SignedIn account={account} /> : <SignIn />;
}

function SignIn() {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Seconds until Supabase allows another code (its default limit is one per 60 s).
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  async function send() {
    setBusy(true);
    setError(null);
    // New addresses get an account on the first code; there is no password.
    const { error } = await supabase.auth.signInWithOtp({
      email: email.trim(),
    });
    setBusy(false);
    if (error) return setError(error.message);
    setSent(true);
    setCode("");
    setWait(60);
  }

  async function verify() {
    setBusy(true);
    setError(null);
    const { error } = await supabase.auth.verifyOtp({
      email: email.trim(),
      token: code.trim(),
      type: "email",
    });
    setBusy(false);
    if (error) setError(error.message);
  }

  return (
    <section>
      <h3>Sign in with your email</h3>
      <p className="muted">
        Sign in to get the shared sounds. You get a code by email, no password
        needed.
      </p>
      <form
        className="sign-in"
        onSubmit={(e) => {
          e.preventDefault();
          if (sent) verify();
          else send();
        }}
      >
        <label className="field">
          Email
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            disabled={sent}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        {sent && (
          <p className="muted">
            We sent a code to {email.trim()}. Not there after a minute? Check
            your spam folder.
          </p>
        )}
        {sent && (
          <label className="field">
            Code from the email
            <input
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6,10}"
              value={code}
              autoFocus
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
        )}
        <div className="row">
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? "One moment…" : sent ? "Sign in" : "Send code"}
          </button>
          {sent && (
            <button
              type="button"
              className="btn"
              disabled={busy || wait > 0}
              onClick={send}
            >
              {wait > 0 ? `Send again in ${wait} s` : "Send again"}
            </button>
          )}
          {sent && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setSent(false);
                setCode("");
                setError(null);
              }}
            >
              Other email
            </button>
          )}
        </div>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function SignedIn({ account }: { account: Account }) {
  const { profile, reloadProfile } = account;
  const isAdmin = profile?.role === "admin";
  const [people, setPeople] = useState<Profile[]>([]);
  const [error, setError] = useState<string | null>(null);

  function load() {
    supabase
      .from("profiles")
      .select("id, email, role, approved")
      .order("approved")
      .order("email")
      .then(({ data, error }) => {
        if (error) setError(error.message);
        else setPeople(data.filter((p) => p.id !== profile?.id));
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
        <h3>Signed in</h3>
        <p className="muted">
          Signed in as {account.session.user.email}.{" "}
          {!profile
            ? "Loading your account…"
            : profile.approved
              ? "To share one of your own sounds, open it with Edit."
              : "You can use the shared sounds. Sharing your own needs the admin's OK."}
        </p>
        <div className="row">
          {profile && !profile.approved && (
            <button type="button" className="btn" onClick={reloadProfile}>
              Check again
            </button>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => supabase.auth.signOut()}
          >
            Sign out
          </button>
        </div>
      </section>
      {isAdmin && (
        <section>
          <h3>Who may share</h3>
          {people.length === 0 && (
            <p className="muted">
              Nobody else has signed in yet. People show up here after their
              first sign-in.
            </p>
          )}
          {people.map((p) => (
            <div key={p.id} className="setting-row">
              <span>
                {p.email}
                {!p.approved && <span className="muted"> (can't share)</span>}
              </span>
              <button
                type="button"
                className={p.approved ? "btn small" : "btn small primary"}
                onClick={() => setApproved(p, !p.approved)}
              >
                {p.approved ? "Stop sharing" : "Allow sharing"}
              </button>
            </div>
          ))}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </section>
      )}
    </>
  );
}
