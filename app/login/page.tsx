"use client";

import { useState, type FormEvent } from "react";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
} from "firebase/auth";
import { auth } from "../../lib/firebase";
import { useRouter } from "next/navigation";
import "../studio.css";
import styles from "./auth.module.css";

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
  const [showPassword, setShowPassword] = useState(false);

  function switchMode(next: Mode) {
    if (loading) return;
    setMode(next);
    setPassword("");
    setShowPassword(false);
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
    <main className={"studio " + styles.shell}>
      <div className={styles.top}>
        <a href="/" className="studio-brand" aria-label="ForgeAI home"><span className="studio-mark">F<span /></span><div><strong>ForgeAI</strong><small>CREATIVE STUDIO</small></div></a>
        <a href="/" className={styles.back}><span aria-hidden="true">←</span> Studio</a>
      </div>
      <div className={styles.layout}>
        <aside className={styles.story}>
          <div className={styles.art} aria-hidden="true">
            <div className={styles.orbit}/><div className={styles.orbitTwo}/>
            <div className={styles.window}><div className={styles.windowBar}><i/><i/><i/></div><div className={styles.windowBody}><div className={styles.artMark}>✳</div><div className={styles.lines}><i/><i/><i/></div></div><div className={styles.windowCards}><i/><i/><i/></div></div>
            <div className={styles.artTag}><span className="studio-dot"/> STUDIO ACCESS</div>
          </div>
          <div className={styles.kicker}><span className="studio-dot"/> YOUR CREATIVE WORKSPACE</div>
          <h2>Ideas take <em>shape.</em></h2>
          <p>Imagine it. Build it. Make it yours.</p>
        </aside>
        <section className={styles.panel} aria-labelledby="auth-title">
          <div className={styles.kicker}><span className="studio-dot"/> {mode==="reset"?"ACCOUNT RECOVERY":mode==="signup"?"JOIN THE STUDIO":"STUDIO ACCESS"}</div>
          <h1 id="auth-title">{mode==="reset"?"Reset your password.":mode==="signup"?"Create your account.":"Welcome back."}</h1>
          <p className={styles.description}>{mode==="reset"?"We'll send a secure reset link to your account email.":mode==="signup"?"Start creating websites with AI.":"Sign in to continue creating."}</p>
          {mode!=="reset" && <div className={styles.tabs} role="group" aria-label="Account mode"><button type="button" aria-pressed={mode==="signin"} disabled={loading} onClick={()=>switchMode("signin")}>Sign in</button><button type="button" aria-pressed={mode==="signup"} disabled={loading} onClick={()=>switchMode("signup")}>Create account</button></div>}
          <form onSubmit={handleSubmit} className={styles.form}>
            <label htmlFor="email">Email address</label>
            <input id="email" type="email" name="email" autoComplete="email" inputMode="email" required placeholder="you@example.com" value={email} disabled={loading} onChange={e=>{setEmail(e.target.value);setNotice("");setError("");}} />
            {mode!=="reset" && <>
              <label htmlFor="password">Password</label>
              <div className={styles.password}>
                <input id="password" type={showPassword?"text":"password"} name="password" autoComplete={mode==="signup"?"new-password":"current-password"} minLength={mode==="signup"?6:undefined} required placeholder={mode==="signup"?"At least 6 characters":"Enter your password"} value={password} disabled={loading} onChange={e=>setPassword(e.target.value)} />
                <button type="button" disabled={loading} aria-label={showPassword?"Hide password":"Show password"} aria-pressed={showPassword} onClick={()=>setShowPassword(!showPassword)}>{showPassword?"Hide":"Show"}</button>
              </div>
            </>}
            {mode==="signin" && <button type="button" disabled={loading} className={styles.forgot} onClick={()=>switchMode("reset")}>Forgot password?</button>}
            {error && <div role="alert" className={styles.error}>{error}</div>}
            {notice && <div role="status" className={styles.notice}><strong>Check your inbox</strong><p>{notice}</p></div>}
            <button type="submit" disabled={loading || (mode==="reset" && Boolean(notice))} className={"studio-primary "+styles.submit}>{loading?"Please wait…":mode==="reset"?"Send reset link":mode==="signup"?"Create account":"Sign in"}<span aria-hidden="true">→</span></button>
          </form>
          <button type="button" disabled={loading} className={styles.switch} onClick={()=>switchMode(mode==="signin"?"signup":"signin")}>{mode==="reset"?"← Back to sign in":mode==="signup"?"Already have an account? Sign in":"New to ForgeAI? Create an account"}</button>
        </section>
      </div>
      <div className={styles.footer}><span>FORGEAI / STUDIO 02</span><span>YOUR IDEAS. YOUR WORKSPACE.</span></div>
    </main>
  );
}
