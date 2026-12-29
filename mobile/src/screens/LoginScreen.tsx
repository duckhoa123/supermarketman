import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { createAccount, devMode, devSignIn, sendPasswordReset, signInWithPassword } from "../api";
import { s } from "../theme";

const MIN_PASSWORD = 8;
type Mode = "signin" | "signup" | "forgot";
const ACTION: Record<Mode, string> = { signin: "Sign in", signup: "Create account", forgot: "Email me a reset link" };

export default function LoginScreen({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState(devMode ? "owner@example.com" : "");
  const [password, setPassword] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function go(m: Mode) {
    setMode(m);
    setPassword("");
    setNotice("");
    setError("");
  }

  async function submit() {
    setError("");
    setNotice("");
    const address = email.trim();
    if (!address) return setError("Enter your email.");
    if (!devMode && mode !== "forgot" && !password) return setError("Enter your password.");
    if (!devMode && mode === "signup" && password.length < MIN_PASSWORD) {
      return setError(`Use at least ${MIN_PASSWORD} characters for the password.`);
    }
    setBusy(true);
    try {
      let msg = "";
      if (devMode) msg = await devSignIn(address);
      else if (mode === "signup") msg = await createAccount(address, password);
      else if (mode === "forgot") msg = await sendPasswordReset(address);
      else await signInWithPassword(address, password);
      if (msg) setNotice(msg);
      else await onSignedIn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  }

  const link = (to: Mode, label: string) => (
    <Pressable style={s.btnGhost} onPress={() => go(to)}>
      <Text style={s.btnGhostText}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={[s.pad, { marginTop: 48 }]}>
      <Text style={s.h1}>Your restaurant, one question away</Text>
      <Text style={s.muted}>Sales, stock and reviews from your POS, and alerts when something needs you.</Text>
      <TextInput
        style={s.input}
        value={email}
        onChangeText={setEmail}
        placeholder="Work email"
        autoCapitalize="none"
        keyboardType="email-address"
        autoComplete="email"
      />
      {!devMode && mode !== "forgot" && (
        <TextInput
          style={s.input}
          value={password}
          onChangeText={setPassword}
          placeholder={mode === "signup" ? `Password (at least ${MIN_PASSWORD} characters)` : "Password"}
          autoCapitalize="none"
          secureTextEntry
          autoComplete={mode === "signup" ? "new-password" : "current-password"}
          onSubmitEditing={() => void submit()}
        />
      )}
      <Pressable style={s.btn} disabled={busy} onPress={() => void submit()}>
        <Text style={s.btnText}>{devMode ? "Sign in (development)" : ACTION[mode]}</Text>
      </Pressable>
      {notice ? <Text style={s.body}>{notice}</Text> : null}
      {error ? <Text style={s.error}>{error}</Text> : null}
      {!devMode && (mode === "signin" ? <>{link("forgot", "Forgot password?")}{link("signup", "Create an account")}</> : link("signin", "Back to sign in"))}
    </View>
  );
}
