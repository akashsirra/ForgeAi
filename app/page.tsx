"use client";

import { useEffect, useState } from "react";
import { onAuthStateChanged, signOut, type User } from "firebase/auth";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  updateDoc,
  where,
} from "firebase/firestore";
import { auth, db } from "../lib/firebase";
import { downloadWebsite } from "../lib/download-website";
import "./studio.css";

type Project = {
  id: string;
  name: string;
  prompt: string;
  html: string;
  createdAt: string;
  userId: string;
  deploymentUrl?: string;
};

export default function Home() {
  const [prompt, setPrompt] = useState("");
  const [instruction, setInstruction] = useState("");
  const [html, setHtml] = useState("");
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [error, setError] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [showProjects, setShowProjects] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [currentProjectId, setCurrentProjectId] = useState<string | null>(null);
  const [htmlHistory, setHtmlHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [view, setView] = useState<"workspace" | "preview">("workspace");
  const [device, setDevice] = useState<"responsive" | "phone">("responsive");
  const [menuOpen, setMenuOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [showEntrance, setShowEntrance] = useState(true);
  const busy = loading || editing || deploying || saving;

  function pushHistory(newHtml: string) {
    setHtmlHistory((current) => {
      const next = current.slice(0, historyIndex + 1);
      next.push(newHtml);
      return next;
    });
    setHistoryIndex((current) => current + 1);
    setHtml(newHtml);
  }

  function undo() {
    if (historyIndex <= 0) return;

    const newIndex = historyIndex - 1;
    setHistoryIndex(newIndex);
    setHtml(htmlHistory[newIndex]);
  }

  function redo() {
    if (historyIndex >= htmlHistory.length - 1) return;

    const newIndex = historyIndex + 1;
    setHistoryIndex(newIndex);
    setHtml(htmlHistory[newIndex]);
  }

  useEffect(() => {
    const savedProject = sessionStorage.getItem("forgeai-open-project");

    if (savedProject) {
      try {
        const project = JSON.parse(savedProject);

        setPrompt(project.prompt || "");
        setHtml(project.html || "");
        setCurrentProjectId(project.id || null);
        setHtmlHistory(project.html ? [project.html] : []);
        setHistoryIndex(project.html ? 0 : -1);
        // Returning to a saved project should restore the workspace directly.
        setShowEntrance(false);

        sessionStorage.removeItem("forgeai-open-project");
      } catch {
        sessionStorage.removeItem("forgeai-open-project");
      }
    }

    let unsubscribeProjects: (() => void) | undefined;
    const unsubscribeAuth = onAuthStateChanged(auth, (currentUser) => {
      unsubscribeProjects?.();
      unsubscribeProjects = undefined;
      setProjects([]);
      setUser(currentUser);
      setAuthLoading(false);

      if (!currentUser) {
        setProjects([]);
        return;
      }

      const q = query(
        collection(db, "projects"),
        where("userId", "==", currentUser.uid)
      );

      unsubscribeProjects = onSnapshot(
        q,
        (snapshot) => {
          const loaded = snapshot.docs.map((item) => ({
            id: item.id,
            ...item.data(),
          })) as Project[];

          loaded.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setProjects(loaded);
        },
        (err) => {
          console.error(err);
          setError("Could not load your cloud projects.");
        }
      );

    });

    return () => {
      unsubscribeProjects?.();
      unsubscribeAuth();
    };
  }, []);

  async function saveProject() {
    if (!html || busy) return;

    if (!user) {
      window.location.href = "/login";
      return;
    }

    const name =
      prompt.trim().slice(0, 40) || "Untitled ForgeAI Project";

    setSaving(true);
    setNotice("");
    setError("");
    try {
      if (currentProjectId) {
        await updateDoc(doc(db, "projects", currentProjectId), {
          name,
          prompt,
          html,
          updatedAt: new Date().toISOString(),
        });

        setNotice("Project updated.");
      } else {
        const newProject = await addDoc(collection(db, "projects"), {
          name,
          prompt,
          html,
          userId: user.uid,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });

        setCurrentProjectId(newProject.id);

        setNotice("Project saved to your workspace.");
      }
    } catch (err) {
      console.error(err);
      setError("Could not save your project.");
    } finally { setSaving(false); }
  }

  function loadProject(project: Project) {
    setPrompt(project.prompt);
    setHtml(project.html);
    setCurrentProjectId(project.id);
    setHtmlHistory([project.html]);
    setHistoryIndex(0);
    setShowProjects(false);
    setError("");
    setNotice("");
    setView("preview");
  }

  async function deleteProject(id: string) {
    if (!user || busy || !window.confirm("Delete this saved project?")) return;

    try {
      await deleteDoc(doc(db, "projects", id));
      if (currentProjectId === id) setCurrentProjectId(null);
    } catch (err) {
      console.error(err);
      setError("Could not delete the project.");
    }
  }

  async function build() {
    if (!prompt.trim() || busy || authLoading) return;
    if (!user) { setError("Sign in to build your website."); return; }

    setLoading(true);
    setError("");


    try {
      const idToken = await user.getIdToken();
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ prompt }),
      });

      const text = await res.text();

      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error("The AI server returned an invalid response.");
      }

      if (!res.ok) {
        throw new Error(data.error || "Generation failed.");
      }

      if (!data.html) {
        throw new Error("The AI returned no website.");
      }

      pushHistory(data.html);
      setView("preview");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Build failed.");
    } finally {
      setLoading(false);
    }
  }

  async function deploy() {
    if (busy) return;
    if (!html) {
      setError("Build a website before deploying.");
      return;
    }

    if (!user) {
      window.location.href = "/login";
      return;
    }

    setDeploying(true);
    try {
      setError("");

      // Persist content first; only Firebase Admin may write deployment metadata.
      const name = prompt.trim().slice(0, 40) || "Untitled ForgeAI Project";
      let projectId = currentProjectId;
      const now = new Date().toISOString();
      if (projectId) {
        await updateDoc(doc(db, "projects", projectId), {
          name, prompt, html, updatedAt: now,
        });
      } else {
        const saved = await addDoc(collection(db, "projects"), {
          name, prompt, html, userId: user.uid, createdAt: now, updatedAt: now,
        });
        projectId = saved.id;
        setCurrentProjectId(projectId);
      }

      const idToken = await user.getIdToken();
      const res = await fetch("/api/deploy", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ html, projectId, name }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Deployment failed.");
      if (!data.success || typeof data.url !== "string" ||
          !/^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(data.url)) {
        throw new Error("Deployment did not return a verified website URL.");
      }
      window.location.href = data.url;
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : "Deployment failed.");
    } finally {
      setDeploying(false);
    }
  }

  async function edit() {
    if (!html || !instruction.trim() || busy || authLoading) return;
    if (!user) { setError("Sign in to edit your website."); return; }

    setEditing(true);
    setError("");

    try {
      const idToken = await user.getIdToken();
      const res = await fetch("/api/edit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          html,
          instruction,
        }),
      });

      const text = await res.text();

      let data;

      try {
        data = JSON.parse(text);
      } catch {
        throw new Error("The AI server returned an invalid response.");
      }

      if (!res.ok) {
        throw new Error(data.error || "Editing failed.");
      }

      if (!data.html) {
        throw new Error("The AI returned no updated website.");
      }

      pushHistory(data.html);
      setInstruction("");
      setView("preview");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Edit failed.");
    } finally {
      setEditing(false);
    }
  }

  const examples = [
    { title: "Portfolio", detail: "Personal website", prompt: "Build a sleek personal portfolio with a project gallery, about section, and contact information." },
    { title: "Landing page", detail: "Launch a product", prompt: "Create a polished SaaS landing page with a hero, feature grid, pricing, FAQ and responsive navigation." },
    { title: "Dashboard", detail: "Visualize data", prompt: "Build a responsive analytics dashboard with summary cards, charts using CSS, and an activity table." },
  ];

  function newProject() {
    if (busy || (html && !window.confirm("Start a new project? Unsaved changes will be lost."))) return;
    setPrompt(""); setInstruction(""); setHtml(""); setCurrentProjectId(null);
    setHtmlHistory([]); setHistoryIndex(-1); setNotice(""); setError(""); setView("workspace");
  }

  if (authLoading) return <main className="studio studio-loading"><span className="studio-mark">F</span><p>Opening your studio…</p></main>;

  return (
    <main className="studio">
      {showEntrance && <StudioEntrance onEnter={() => setShowEntrance(false)} />}
      <div inert={showEntrance || undefined}>
      <div className="studio-top">
        <div className="studio-brand"><span className="studio-mark">F<span /></span><div><strong>ForgeAI</strong><small>CREATIVE STUDIO</small></div></div>
        <div className="studio-nav">
          <button className="studio-quiet" disabled={busy} onClick={() => setShowProjects(true)}><StudioIcon name="folder" /> <span>Projects</span></button>
          <button className="studio-quiet" onClick={() => setMenuOpen(!menuOpen)} aria-label="Account menu" aria-expanded={menuOpen}><StudioIcon name="menu" /></button>
        </div>
        {menuOpen && <div className="studio-menu">
          {user && <p>{user.email}</p>}
          <button onClick={() => { newProject(); setMenuOpen(false); }} disabled={busy}>New project</button>
          <button disabled={busy} onClick={() => { setMenuOpen(false); setShowEntrance(true); }}>Replay opening</button>
          <a href="/pricing">Plans &amp; pricing</a>
          <a href="https://buymeacoffee.com/Ashu13" target="_blank" rel="noopener noreferrer">Support ForgeAI</a>
          {user ? <button disabled={busy} onClick={async () => { await signOut(auth); setMenuOpen(false); setHtml(""); setPrompt(""); setInstruction(""); setCurrentProjectId(null); setHtmlHistory([]); setHistoryIndex(-1); setView("workspace"); }}>Sign out</button> : <a href="/login">Sign in</a>}
        </div>}
      </div>
      <div className="studio-workbar">
        <div className="studio-project"><span className="studio-dot" /><span>{currentProjectId ? projects.find(p=>p.id===currentProjectId)?.name || "Saved project" : "Untitled project"}</span></div>
        <button className="studio-quiet studio-new" disabled={busy} onClick={newProject}><StudioIcon name="plus" /> New</button>
        <div className="studio-actions">
          <button className="studio-quiet" title="Undo" aria-label="Undo" disabled={busy || historyIndex <= 0} onClick={undo}><StudioIcon name="undo" /></button>
          <button className="studio-quiet" title="Redo" aria-label="Redo" disabled={busy || historyIndex >= htmlHistory.length-1} onClick={redo}><StudioIcon name="redo" /></button>
          <button className="studio-quiet" title="Download HTML" aria-label="Download HTML" disabled={!html || busy} onClick={()=>downloadWebsite(html,prompt.slice(0,60))}><StudioIcon name="download" /></button>
          <button className="studio-quiet" disabled={!html || busy} onClick={saveProject}>{saving?"Saving…":"Save"}</button>
          <button className="studio-primary studio-publish" disabled={!html || busy} onClick={deploy}>{deploying?"Publishing…":"Deploy"}<StudioIcon name="arrow" /></button>
        </div>
      </div>
      <div className="studio-tabs" role="group" aria-label="Workspace view">
        <button aria-pressed={view==="workspace"} onClick={()=>setView("workspace")}><StudioIcon name="spark" /> Build</button>
        <button aria-pressed={view==="preview"} onClick={()=>setView("preview")}><StudioIcon name="screen" /> Preview {html&&<span className="studio-dot" />}</button>
      </div>
      {(error || notice) && <div className={"studio-message "+(error?"studio-error":"")} role={error?"alert":"status"}><span>{error || notice}</span><button aria-label="Dismiss message" onClick={()=>{setError("");setNotice("");}}>×</button></div>}
      <div className="studio-grid" data-view={view}>
        <section className="studio-composer">
          <div className="studio-intro">
            <div className="studio-eyebrow"><span className="studio-dot" /> YOUR CREATIVE WORKSPACE</div>
            <h1>{html?"Make it yours.":<>What will you<br />create <em>today?</em></>}</h1>
            <p>{html?"Refine your website, or generate another direction.":"From a spark of an idea to a real website. Describe it, and make it happen."}</p>
          </div>
          {!user && <a className="studio-signin" href="/login">Sign in to start building <StudioIcon name="arrow" /></a>}
          <div className="studio-input">
            <div className="studio-input-head"><label htmlFor="studio-prompt"><StudioIcon name="spark" /> Describe your website</label><span>{prompt.length}/2000</span></div>
            <textarea id="studio-prompt" rows={5} value={prompt} disabled={busy} onChange={e=>setPrompt(e.target.value.slice(0,2000))} placeholder="A modern portfolio for a photographer, with a minimal gallery and a contact page…" />
            <div className="studio-input-foot"><span>Be specific. Think big.</span><button className="studio-primary" disabled={busy || !prompt.trim() || !user} onClick={build}><StudioIcon name="spark" /> {loading?"Building…":html?"Rebuild":"Generate website"}<StudioIcon name="arrow" /></button></div>
          </div>
          {busy && <div className="studio-progress" role="status"><span className="studio-spinner" /><div><strong>{loading?"Creating your website":editing?"Applying your changes":deploying?"Preparing deployment":"Saving your work"}</strong><small>{loading || editing?"Waiting for the AI provider.":"Please keep this page open."}</small></div></div>}
          {!html && <div className="studio-examples"><h2>Start with an idea</h2><div className="studio-example-grid">{examples.map((item,i)=><button key={item.title} disabled={busy} onClick={()=>setPrompt(item.prompt)}><span className="studio-example-icon"><StudioIcon name={i===0?"person":i===1?"screen":"grid"} /></span><span><strong>{item.title}</strong><small>{item.detail}</small></span><StudioIcon name="arrow" /></button>)}</div></div>}
          {html && <div className="studio-refine"><h2>Refine the result</h2><div className="studio-input"><label className="studio-edit-label" htmlFor="studio-instruction">What should change?</label><textarea id="studio-instruction" rows={3} value={instruction} disabled={busy} onChange={e=>setInstruction(e.target.value.slice(0,4000))} placeholder="Add a pricing section, refine the colors…" /><div className="studio-input-foot"><span>{instruction.length}/4000</span><button className="studio-primary" disabled={busy || !instruction.trim() || !user} onClick={edit}>{editing?"Applying…":"Apply changes"}<StudioIcon name="arrow" /></button></div></div><div className="studio-chips">{["Make it more modern","Improve mobile layout","Add a pricing section"].map(idea=><button disabled={busy} key={idea} onClick={()=>setInstruction(idea)}>{idea}</button>)}</div></div>}
          <p className="studio-note">Your designs are editable and exportable as standalone HTML.</p>
        </section>
        <section className="studio-preview">
          <div className="studio-preview-top"><div><StudioIcon name="screen" /><strong>Live preview</strong></div><div className="studio-devices" role="group" aria-label="Preview size"><button aria-label="Responsive preview" aria-pressed={device==="responsive"} onClick={()=>setDevice("responsive")}><StudioIcon name="screen" /></button><button aria-label="Phone preview" aria-pressed={device==="phone"} onClick={()=>setDevice("phone")}><StudioIcon name="phone" /></button></div></div>
          <div className="studio-canvas">
            {html ? <div className={"studio-browser "+(device==="phone"?"studio-phone":"")}><div className="studio-browser-bar"><span /><span /><span /><small>Website preview</small></div><iframe title="ForgeAI Preview" srcDoc={html} sandbox="allow-scripts allow-forms allow-modals" /></div> : <div className="studio-empty"><div className="studio-art" aria-hidden="true"><div className="studio-art-back"/><div className="studio-art-front"><span/><span/><div/><div/><div/></div><div className="studio-art-star">✳</div></div><h2>{loading?"Creating your website…":"A blank canvas. Endless potential."}</h2><p>{loading?"Your preview will appear when the result is ready.":"Generate a website to see it come to life here."}</p><button className="studio-quiet studio-return" onClick={()=>setView("workspace")}>Return to builder <StudioIcon name="arrow" /></button></div>}
          </div>
          <div className="studio-preview-foot"><span><span className="studio-dot" /> {html?"Preview available":"Waiting for a design"}</span><span>{device==="phone"?"Phone":"Responsive"} view</span></div>
        </section>
      </div>
      {showProjects && <div className="studio-overlay" onClick={()=>setShowProjects(false)}><section className="studio-dialog" role="dialog" aria-modal="true" aria-label="Saved projects" onClick={e=>e.stopPropagation()}><div className="studio-dialog-head"><h2>Your projects</h2><button className="studio-quiet" aria-label="Close projects" onClick={()=>setShowProjects(false)}>×</button></div>{!user?<a href="/login">Sign in to view your saved projects.</a>:projects.length===0?<p>No saved projects yet.</p>:<div className="studio-project-list">{projects.map(project=><div key={project.id}><button disabled={busy} onClick={()=>{if(!html || window.confirm("Open this project? Unsaved changes will be lost."))loadProject(project);}}><strong>{project.name}</strong><small>{new Date(project.createdAt).toLocaleDateString()}</small></button><button disabled={busy} aria-label={"Delete "+project.name} onClick={()=>deleteProject(project.id)}><StudioIcon name="trash"/></button></div>)}</div>}<a className="studio-all-projects" href="/projects">Open project library <StudioIcon name="arrow" /></a></section></div>}
      </div>
    </main>
  );
}

function StudioEntrance({ onEnter }: { onEnter: () => void }) {
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, []);
  useEffect(() => {
    if (!opening) return;
    const timer = window.setTimeout(onEnter, 920);
    return () => window.clearTimeout(timer);
  }, [opening, onEnter]);
  function enter() {
    if (opening) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) onEnter();
    else setOpening(true);
  }
  return (
    <section className={"studio-entrance" + (opening ? " studio-entrance-opening" : "")} role="dialog" aria-modal="true" aria-labelledby="studio-entry-title" onKeyDown={e => { if (e.key === "Escape") onEnter(); }}>
      <div className="studio-entry-shutter studio-entry-left" aria-hidden="true" />
      <div className="studio-entry-shutter studio-entry-right" aria-hidden="true" />
      <div className="studio-entry-content">
        <div className="studio-entry-top"><div className="studio-brand"><span className="studio-mark">F<span /></span><div><strong>ForgeAI</strong><small>CREATIVE STUDIO</small></div></div><button className="studio-entry-skip" onClick={onEnter}>Skip intro <StudioIcon name="arrow" /></button></div>
        <div className="studio-entry-center">
          <div className="studio-entry-kicker"><span className="studio-dot" /> THE START OF SOMETHING</div>
          <button className="studio-entry-window" onClick={enter} disabled={opening} aria-label="Open the studio window" autoFocus>
            <div className="studio-entry-window-grid" aria-hidden="true" />
            <div className="studio-entry-window-inner" aria-hidden="true"><div className="studio-entry-orbit studio-entry-orbit-one"/><div className="studio-entry-orbit studio-entry-orbit-two"/><div className="studio-entry-core"><StudioIcon name="spark" /></div></div>
            <div className="studio-entry-glass studio-entry-glass-left" aria-hidden="true"><span>01 / IDEA</span><i /></div><div className="studio-entry-glass studio-entry-glass-right" aria-hidden="true"><span>02 / CREATE</span><i /></div>
            <div className="studio-entry-window-label" aria-hidden="true"><span className="studio-dot"/> STUDIO ACCESS</div>
          </button>
          <h1 id="studio-entry-title">Ideas take <em>shape.</em></h1>
          <p>Open a window into your next creation.</p>
          <button className="studio-primary studio-entry-enter" onClick={enter} disabled={opening}>{opening ? "Opening studio…" : "Open the studio"}<StudioIcon name="arrow" /></button>
          <small className="studio-entry-hint">Tap the window to begin</small>
        </div>
        <div className="studio-entry-footer"><span>FORGEAI / STUDIO 02</span><span><span className="studio-dot" /> READY TO CREATE</span></div>
      </div>
    </section>
  );
}

function StudioIcon({name}:{name:string}) {
  const paths: Record<string,string> = { folder:"M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11H3Z", menu:"M5 6h14M5 12h14M5 18h14", plus:"M12 5v14M5 12h14", arrow:"M5 12h14m-6-6 6 6-6 6", undo:"m8 5-5 5 5 5M3 10h11a6 6 0 0 1 0 12", redo:"m16 5 5 5-5 5m5-5H10a6 6 0 0 0 0 12", download:"M12 3v12m-5-5 5 5 5-5M4 18v3h16v-3", spark:"m12 2 2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6L12 2Z", screen:"M3 4h18v13H3ZM8 21h8m-4-4v4", phone:"M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm4 17h2", person:"M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21v-2a8 8 0 0 1 16 0v2", grid:"M3 3h7v7H3Zm11 0h7v7h-7ZM3 14h7v7H3Zm11 0h7v7h-7Z", trash:"M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7" };
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]||paths.spark}/></svg>;
}
