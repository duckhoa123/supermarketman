// Sign-in: Supabase Auth in production; a dev-only email sign-in when VITE_SUPABASE_URL is not set.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
// Supabase's "publishable" key (sb_publishable_...) or, on older projects, the legacy "anon" key.
const SUPABASE_ANON_KEY = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY) as
  | string
  | undefined;
// Show "Continue with Google" only once the Google provider is enabled in Supabase.
export const googleSignIn = import.meta.env.VITE_GOOGLE_SIGNIN === "true";

export const MIN_PASSWORD = 8;

// Opened from a "reset your password" email? Read before the client starts, because it clears the address.
let resetting = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("type") === "recovery";
export const isResettingPassword = () => resetting;
export const doneResettingPassword = () => { resetting = false; };

export const supabase: SupabaseClient | null =
  SUPABASE_URL && SUPABASE_ANON_KEY ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

export const devMode = supabase === null;
const DEV_KEY = "pass.devEmail";

export async function getToken(): Promise<string | null> {
  if (supabase) {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  }
  const email = localStorageGet(DEV_KEY);
  return email ? `dev:${email}` : null;
}

export async function signInWithEmail(email: string): Promise<string> {
  if (supabase) {
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: window.location.origin },
    });
    if (error) throw new Error(error.message);
    return "Check your email for a sign-in link.";
  }
  localStorageSet(DEV_KEY, email.trim().toLowerCase());
  return "";
}

/** Supabase's messages in words that say what to do next. */
function friendly(error: { message: string; code?: string }): Error {
  const m = error.message.toLowerCase();
  if (error.code === "invalid_credentials" || m.includes("invalid login credentials")) {
    return new Error("Wrong email or password. If you've only used an email link or Google before, choose \"Forgot password?\" to set one.");
  }
  if (error.code === "email_not_confirmed" || m.includes("email not confirmed")) {
    return new Error("Confirm your email first: open the link we sent when you created the account.");
  }
  return new Error(error.message);
}

export async function signInWithPassword(email: string, password: string): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw friendly(error);
}

/** Returns a message to show, or "" when the account is ready and signed in. */
export async function createAccount(email: string, password: string): Promise<string> {
  if (!supabase) return "";
  const { data, error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin } });
  if (error) throw friendly(error);
  // An email that already has an account comes back with no identities (and no email is sent).
  if (data.user && data.user.identities?.length === 0) {
    throw new Error("This email already has an account. Sign in, or choose \"Forgot password?\" to set a password.");
  }
  return data.session ? "" : "Check your email and open the link to confirm your account.";
}

export async function sendPasswordReset(email: string): Promise<string> {
  if (!supabase) return "";
  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin });
  if (error) throw friendly(error);
  return "If that email has an account, a link to choose a new password is on its way.";
}

/** Set or change the signed-in person's password. */
export async function setPassword(password: string): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw friendly(error);
}

export async function signInWithGoogle(): Promise<void> {
  if (!supabase) return;
  await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: window.location.origin } });
}

export async function signOut(): Promise<void> {
  // This device only: the default signs the person out everywhere.
  if (supabase) await supabase.auth.signOut({ scope: "local" });
  localStorageRemove(DEV_KEY);
}

export function onAuthChange(cb: () => void): () => void {
  if (!supabase) return () => undefined;
  const { data } = supabase.auth.onAuthStateChange(() => cb());
  return () => data.subscription.unsubscribe();
}

function localStorageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function localStorageSet(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: dev sign-in lasts for this tab only */
  }
}
function localStorageRemove(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}
