import "react-native-url-polyfill/auto";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import Constants from "expo-constants";

type Extra = { apiUrl?: string; supabaseUrl?: string; supabaseAnonKey?: string };
const extra = (Constants.expoConfig?.extra ?? {}) as Extra;

export const API_URL = (extra.apiUrl || "http://localhost:8000").trim().replace(/\/+$/, "");
export const supabase: SupabaseClient | null =
  extra.supabaseUrl && extra.supabaseAnonKey
    ? createClient(extra.supabaseUrl, extra.supabaseAnonKey, {
        auth: { storage: AsyncStorage, autoRefreshToken: true, persistSession: true, detectSessionInUrl: false },
      })
    : null;
export const devMode = supabase === null;
const DEV_KEY = "pass.devEmail";

export async function getToken(): Promise<string | null> {
  if (supabase) {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  }
  const email = await AsyncStorage.getItem(DEV_KEY);
  return email ? `dev:${email}` : null;
}

/** Development only (no Supabase set up): any email, no password. */
export async function devSignIn(email: string): Promise<string> {
  await AsyncStorage.setItem(DEV_KEY, email.trim().toLowerCase());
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
  const { data, error } = await supabase.auth.signUp({ email, password });
  if (error) throw friendly(error);
  // An email that already has an account comes back with no identities (and no email is sent).
  if (data.user && data.user.identities?.length === 0) {
    throw new Error("This email already has an account. Sign in, or choose \"Forgot password?\" to set a password.");
  }
  return data.session ? "" : "Check your email and open the link to confirm your account, then sign in here.";
}

export async function sendPasswordReset(email: string): Promise<string> {
  if (!supabase) return "";
  // The link opens the web app (Supabase's Site URL), where the new password is chosen.
  const { error } = await supabase.auth.resetPasswordForEmail(email);
  if (error) throw friendly(error);
  return "If that email has an account, a link to choose a new password is on its way. Then sign in here with it.";
}

export async function signOut(): Promise<void> {
  // This device only: the default signs the person out everywhere.
  if (supabase) await supabase.auth.signOut({ scope: "local" });
  await AsyncStorage.removeItem(DEV_KEY);
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = await getToken();
  const res = await fetch(`${API_URL}${path}`, {
    method: init.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (typeof data.detail === "string") message = data.detail;
    } catch {
      // not JSON
    }
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return (await res.json()) as T;
}

export type ChatEvent = { type: string; [key: string]: unknown };

/** React Native's fetch can't stream, so read the whole event stream and return the events. */
export async function chat(
  locationId: string,
  body: { message: string; conversation_id?: string; deep?: boolean }
): Promise<ChatEvent[]> {
  const token = await getToken();
  const res = await fetch(`${API_URL}/locations/${locationId}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  const text = await res.text();
  return text
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6)) as ChatEvent);
}

export type Location = { id: string; name: string; currency: string; timezone: string };
export type Me = { id: string; email: string; locations: Location[] };
