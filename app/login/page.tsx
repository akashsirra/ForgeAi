"use client";

import { useState, type FormEvent } from "react";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
} from "firebase/auth";
import { auth } from "../../lib/firebase";
import { useRouter } from "next/navigation";

type Mode = "signin" | "signup" | "reset";
const resetMessage = "If an account exists for this email, you will receive a password reset link. Check your inbox and spam folder.";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<Mode>("signin");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function switchMode(next: Mode) {
    if (loading) return;
    setMode(next);
    setPassword("");
    setError("");
    setNotice("");
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    setLoading(true);
    setError("");
    setNotice("");

    try {
      if (mode === "reset") {
        await sendPasswordResetEmail(auth, email.trim());
        setNotice(resetMessage);
        return;
      }
      if (mode === "signup") {
        await createUserWithEmailAndPassword(auth, email.trim(), password);
      } else {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      }
      setPassword("");
      router.push("/");
    } catch (err: unknown) {
      const code = typeof err === "object" && err !== null && "code" in err ? String(err.code) : "";
      if (mode === "reset" && code === "auth/user-not-found") {
        // Do not disclose whether a particular address is registered.
        setNotice(resetMessage);
      } else if (code === "auth/too-many-requests") {
        setError("Too many attempts. Please try again later.");
      } else if (code === "auth/network-request-failed") {
        setError("Connection failed. Check your internet connection and try again.");
      } else if (code === "auth/invalid-email") {
        setError("Enter a valid email address.");
      } else if (mode === "reset") {
        setError("Unable to request a reset right now. Please try again later.");
      } else if (mode === "signup" && code === "auth/weak-password") {
        setError("Choose a stronger password of at least six characters.");
      } else if (mode === "signup") {
        setError("Unable to create an account. Try signing in or resetting your password.");
      } else {
        setError("Unable to sign in. Check your email and password, or reset your password.");
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-zinc-950 px-5 text-white">
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-6">
        <div className="mb-6 text-center">
          <div className="text-4xl">⚒️</div>
          <h1 className="mt-3 text-2xl font-bold">
            {mode === "reset" ? "Reset your password" : mode === "signup" ? "Create your ForgeAI account" : "Welcome back"}
          </h1>
          <p className="mt-2 text-sm text-zinc-400">
            {mode === "reset" ? "Enter your account email to request a secure reset link." : mode === "signup" ? "Start building with AI." : "Sign in to access your projects."}
          </p>
        </div>
        <form onSubmit={handleSubmit}>
          <label htmlFor="email" className="mb-1 block text-sm text-zinc-300">Email</label>
          <input id="email" type="email" name="email" autoComplete="email" inputMode="email"
            required placeholder="Email" value={email} disabled={loading}
            onChange={(e) => setEmail(e.target.value)}
            className="mb-3 w-full rounded-xl border border-zinc-800 bg-zinc-950 p-3 outline-none focus:border-zinc-400" />
          {mode !== "reset" && <>
            <label htmlFor="password" className="mb-1 block text-sm text-zinc-300">Password</label>
            <input id="password" type="password" name="password"
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              minLength={mode === "signup" ? 6 : undefined} required placeholder="Password"
              value={password} disabled={loading} onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-xl border border-zinc-800 bg-zinc-950 p-3 outline-none focus:border-zinc-400" />
          </>}
          {mode === "signin" && <button type="button" disabled={loading}
            onClick={() => switchMode("reset")} className="mt-3 block text-sm text-zinc-300 underline underline-offset-4 hover:text-white">
            Forgot password?
          </button>}
          {error && <div role="alert" className="mt-3 rounded-xl bg-red-950/50 p-3 text-sm text-red-300">{error}</div>}
          {notice && <div role="status" className="mt-3 rounded-xl bg-zinc-800 p-3 text-sm text-zinc-100">{notice}</div>}
          <button type="submit" disabled={loading || (mode === "reset" && Boolean(notice))}
            className="mt-4 w-full rounded-xl bg-white p-3 font-bold text-black disabled:opacity-50">
            {loading ? "Please wait..." : mode === "reset" ? "Send reset link" : mode === "signup" ? "Create account" : "Sign in"}
          </button>
        </form>
        <button type="button" disabled={loading}
          onClick={() => switchMode(mode === "signin" ? "signup" : "signin")}
          className="mt-4 w-full text-sm text-zinc-400 hover:text-white">
          {mode === "reset" ? "Back to sign in" : mode === "signup" ? "Already have an account? Sign in" : "Don't have an account? Create one"}
        </button>
      </div>
    </main>
  );
}
