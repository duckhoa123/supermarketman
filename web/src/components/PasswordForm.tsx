import { useState, type FormEvent } from "react";
import { MIN_PASSWORD, setPassword } from "../lib/auth";

/** Choose a password for the signed-in account: after a reset link, or from Settings. */
export default function PasswordForm({ email, onSaved }: { email: string; onSaved: () => void }) {
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (first !== second) return setError("The two passwords don't match.");
    setBusy(true);
    setError("");
    try {
      await setPassword(first);
      setFirst("");
      setSecond("");
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the password.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" style={{ gap: 12, maxWidth: 320 }} onSubmit={submit}>
      {/* Lets password managers save it against the right account. */}
      <input type="email" name="email" autoComplete="username" value={email} readOnly hidden />
      <label className="stack" style={{ gap: 6 }}>
        <span className="small">New password (at least {MIN_PASSWORD} characters)</span>
        <input className="input" type="password" required minLength={MIN_PASSWORD} autoComplete="new-password" value={first} onChange={(e) => setFirst(e.target.value)} />
      </label>
      <label className="stack" style={{ gap: 6 }}>
        <span className="small">Type it again</span>
        <input className="input" type="password" required autoComplete="new-password" value={second} onChange={(e) => setSecond(e.target.value)} />
      </label>
      {error && <p className="small error" role="alert">{error}</p>}
      <button className="btn primary" style={{ alignSelf: "flex-start" }} disabled={busy}>{busy ? "Saving…" : "Save password"}</button>
    </form>
  );
}
