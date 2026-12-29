import { useState, type FormEvent } from "react";
import {
  createAccount, devMode, googleSignIn, MIN_PASSWORD, sendPasswordReset, signInWithEmail, signInWithGoogle, signInWithPassword,
} from "../lib/auth";

// Supabase sends people back with "#error=...&error_code=otp_expired" when an emailed link is old or already used.
function linkError(): string {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  if (!params.get("error")) return "";
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  if (params.get("error_code") === "otp_expired") {
    return "That link has expired or was already used. Request a new one below and open it once.";
  }
  return params.get("error_description") || "Sign-in didn't complete. Please try again.";
}

type View = "signin" | "signup" | "forgot" | "link";
const ACTION: Record<View, string> = {
  signin: "Sign in", signup: "Create account", forgot: "Email me a reset link", link: "Email me a sign-in link",
};

export default function Login({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const [view, setView] = useState<View>("signin");
  const [email, setEmail] = useState(devMode ? "owner@example.com" : "");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState(linkError);
  const [busy, setBusy] = useState(false);
  const withPassword = !devMode && (view === "signin" || view === "signup");

  function go(v: View) {
    setView(v);
    setPassword("");
    setNotice("");
    setError("");
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const address = email.trim();
      let msg = "";
      if (devMode || view === "link") msg = await signInWithEmail(address);
      else if (view === "signup") msg = await createAccount(address, password);
      else if (view === "forgot") msg = await sendPasswordReset(address);
      else await signInWithPassword(address, password);
      if (msg) setNotice(msg);
      else await onSignedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  }

  const link = (to: View, label: string) => (
    <button type="button" className="linkish small" onClick={() => go(to)}>{label}</button>
  );

  return (
    <div className="center">
      <form className="card-narrow" onSubmit={submit}>
        <div className="brand" style={{ padding: 0 }}>
          <img src="/icon.svg" alt="" />
          Pass
        </div>
        <h1>{view === "signup" ? "Create your account" : view === "forgot" ? "Reset your password" : "Your restaurant, one question away"}</h1>
        <p className="muted">
          {view === "signup" ? "Use the same email and password on any device to see the same restaurant."
            : view === "forgot" ? "We'll email you a link to choose a new password. Use this too if you've only signed in with an email link before."
            : "Ask about sales, stock and reviews from your POS, and get told when something needs you."}
        </p>
        <label className="stack" style={{ gap: 6 }}>
          <span className="small">Work email</span>
          <input className="input" type="email" name="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        {withPassword && (
          <div className="stack" style={{ gap: 6 }}>
            <label className="stack" style={{ gap: 6 }}>
              <span className="small">Password</span>
              <input className="input" type={show ? "text" : "password"} name="password" required
                minLength={view === "signup" ? MIN_PASSWORD : undefined}
                autoComplete={view === "signup" ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            <div className="spread">
              <label className="check small"><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show password</label>
              {view === "signin" ? link("forgot", "Forgot password?") : <span className="small muted">At least {MIN_PASSWORD} characters</span>}
            </div>
          </div>
        )}
        <button className="btn primary" disabled={busy}>{devMode ? "Sign in (development)" : ACTION[view]}</button>
        {!devMode && googleSignIn && (view === "signin" || view === "signup") && (
          <button type="button" className="btn" onClick={() => void signInWithGoogle()}>
            Continue with Google
          </button>
        )}
        {devMode && (
          <p className="small muted">
            Development sign-in: no password needed. Run the seed script for this email to get a demo restaurant.
          </p>
        )}
        {notice && <p className="up" role="status">{notice}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {!devMode && (
          <div className="spread">
            {view === "signin" ? <>{link("signup", "Create an account")}{link("link", "Email me a link instead")}</> : link("signin", "Back to sign in")}
          </div>
        )}
      </form>
    </div>
  );
}
