import { NextResponse } from "next/server";
import { getAdminAuth, getAdminDb } from "../../../lib/firebase-admin";
import { FREE_DEPLOYMENTS_PER_MONTH, hasVerifiedPro } from "../../../lib/billing";
import { createHash } from "node:crypto";

const VERCEL_API = "https://api.vercel.com";
const MAX_HTML_BYTES = 2_000_000;
const REQUEST_TIMEOUT_MS = 30_000;

async function vercelRequest(path: string, token: string, options: RequestInit = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    return await fetch(`${VERCEL_API}${path}`, {
      ...options,
      signal: options.signal ?? controller.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });
  } finally {
    clearTimeout(timeout);
  }
}

function getConfiguredVercelPath(path: string) {
  const teamId = process.env.VERCEL_TEAM_ID;
  if (!teamId) return path;
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}teamId=${encodeURIComponent(teamId)}`;
}

function makeProjectSlug(name: string, suffix: string) {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${base || "forgeai-site"}-${suffix.slice(0, 6)}`;
}

async function updateProjectDeployment(projectId: string, userId: string, values: Record<string, unknown>) {
  try {
    const db = getAdminDb();
    const ref = db.collection("projects").doc(projectId);
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (snapshot.exists && snapshot.data()?.userId === userId) {
        transaction.update(ref, { ...values, updatedAt: new Date().toISOString() });
      }
    });
  } catch (error) {
    console.error("Could not update project deployment metadata:", error);
  }
}

async function updateDeploymentRecord(deploymentRecordId: string, values: Record<string, unknown>) {
  try {
    await getAdminDb().collection("deployments").doc(deploymentRecordId).update({
      ...values,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Could not update deployment record:", error);
  }
}

export async function POST(req: Request) {
  let projectId: string | null = null;
  let deploymentRecordId: string | null = null;
  let authenticatedUid: string | null = null;

  try {
    const token = process.env.VERCEL_TOKEN;
    // A separate, static-only hosting project is required. Never fall back to the builder project.
    const configuredProjectId = process.env.FORGEAI_SITE_PROJECT_ID;
    const builderProjectId = process.env.FORGEAI_BUILDER_PROJECT_ID;
    const siteProjectName = process.env.FORGEAI_SITE_PROJECT_NAME;

    if (!token || !configuredProjectId || !builderProjectId || !siteProjectName || configuredProjectId === builderProjectId) {
      return NextResponse.json({ error: "Hosted deployment is not configured safely. Download your HTML instead." }, { status: 503 });
    }

    const authHeader = req.headers.get("authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    let decodedToken;
    try {
      decodedToken = await getAdminAuth().verifyIdToken(authHeader.slice(7));
    } catch {
      return NextResponse.json({ error: "Invalid or expired authentication token." }, { status: 401 });
    }

    authenticatedUid = decodedToken.uid;
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }

    const requestData = typeof body === "object" && body !== null
      ? (body as { html?: unknown; projectId?: unknown; name?: unknown })
      : {};

    const html = requestData.html;
    const requestedProjectId = typeof requestData.projectId === "string" ? requestData.projectId : null;
    if (!requestedProjectId || !/^[A-Za-z0-9_-]{1,128}$/.test(requestedProjectId)) {
      return NextResponse.json({ error: "Invalid project ID." }, { status: 400 });
    }

    if (typeof html !== "string" || !html.trim()) {
      return NextResponse.json({ error: "No website HTML was provided." }, { status: 400 });
    }

    if (new TextEncoder().encode(html).byteLength > MAX_HTML_BYTES) {
      return NextResponse.json({ error: "Website HTML is too large to deploy." }, { status: 413 });
    }

    const db = getAdminDb();
    const month = new Date().toISOString().slice(0, 7);
    const reservationId = createHash("sha256").update(JSON.stringify([decodedToken.uid, requestedProjectId, month, html])).digest("hex");
    const deploymentRef = db.collection("deployments").doc(reservationId);

    let projectName = typeof requestData.name === "string" && requestData.name.trim()
      ? requestData.name.trim()
      : "ForgeAI Site";
    let projectSlug = makeProjectSlug(projectName, requestedProjectId);

    if (requestedProjectId) {
      const projectSnapshot = await db.collection("projects").doc(requestedProjectId).get();
      if (!projectSnapshot.exists) {
        return NextResponse.json({ error: "Project not found." }, { status: 404 });
      }

      const project = projectSnapshot.data();
      if (project?.userId !== decodedToken.uid) {
        return NextResponse.json({ error: "You do not have access to this project." }, { status: 403 });
      }

      projectId = requestedProjectId;
      projectName = typeof project.name === "string" && project.name.trim() ? project.name.trim() : projectName;
      projectSlug = makeProjectSlug(projectName, projectId);
    }

    // Verify the configured hosting project with the actual server token before reserving quota.
    const accessResponse = await vercelRequest(getConfiguredVercelPath(`/v9/projects/${encodeURIComponent(configuredProjectId)}`), token);
    if (!accessResponse.ok) {
      console.warn("ForgeAI hosting preflight rejected", { status: accessResponse.status });
      return NextResponse.json({ error: "Website hosting is temporarily unavailable. The hosting administrator must verify the Vercel connection. Your HTML is still saved and exportable." }, { status: 503 });
    }
    const hostingProject = await accessResponse.json();
    if (hostingProject.id !== configuredProjectId || hostingProject.name !== siteProjectName || hostingProject.id === builderProjectId) {
      return NextResponse.json({ error: "Hosted deployment is not configured safely. Download your HTML instead." }, { status: 503 });
    }

    // Quota and deployment record are committed atomically before external work.
    // Failed/unknown attempts consume quota: no automatic retry or refund.
    const monthRef = db.collection("deploymentUsage").doc(decodedToken.uid).collection("months").doc(month);
    const globalRef = db.collection("deploymentGlobalUsage").doc(month);
    const projectRef = db.collection("projects").doc(requestedProjectId);
    const reservation = await db.runTransaction(async (tx) => {
      const [existing, owned, usage, total, billing] = await Promise.all([
        tx.get(deploymentRef), tx.get(projectRef), tx.get(monthRef), tx.get(globalRef),
        tx.get(db.collection("users").doc(decodedToken.uid)),
      ]);
      if (!owned.exists || owned.data()?.userId !== decodedToken.uid) return { kind: "forbidden" as const };
      if (existing.exists) {
        const record = existing.data();
        // A single retry is permitted for an explicit provider authorization rejection,
        // including the legacy error, but never for timeouts or ambiguous deployments.
        if (record?.userId === decodedToken.uid && record.projectId === requestedProjectId &&
            record.status === "failed" && !record.deploymentId && record.authorizationRetryUsed !== true &&
            (record.errorCode === "provider_authorization" || record.error === "Not authorized")) {
          const now = new Date().toISOString();
          tx.update(deploymentRef, { status: "deploying", error: null, errorCode: null, authorizationRetryUsed: true, updatedAt: now });
          tx.update(projectRef, { deploymentStatus: "deploying", deploymentError: null, updatedAt: now });
          return { kind: "reserved" as const, plan: hasVerifiedPro(billing.data()) ? "pro" : "free" };
        }
        return { kind: "existing" as const, data: record };
      }
      const account = billing.data();
      const pro = hasVerifiedPro(account);
      const used = usage.data()?.used ?? 0;
      const global = total.data()?.used ?? 0;
      if (!Number.isSafeInteger(used) || used < 0 || !Number.isSafeInteger(global) || global < 0) {
        return { kind: "limited" as const };
      }
      const now = new Date().toISOString();
      let recoveredAuthorization = false;
      if (used >= (pro ? 10 : FREE_DEPLOYMENTS_PER_MONTH) || global >= 20) {
        // Transfer an already-charged attempt to edited HTML only when the same
        // project and owner had an explicit authorization rejection this month.
        // Read and consume the original reservation atomically; no quota reset.
        if (used < 1 || global < 1) return { kind: "limited" as const };
        const priorAttempts = await tx.get(db.collection("deployments").where("projectId", "==", requestedProjectId));
        const recoverable = priorAttempts.docs.find(snapshot => {
          const record = snapshot.data();
          return record.userId === decodedToken.uid && record.projectId === requestedProjectId &&
            typeof record.createdAt === "string" && record.createdAt.slice(0, 7) === month &&
            record.status === "failed" && !record.deploymentId && record.authorizationRetryUsed !== true &&
            (record.errorCode === "provider_authorization" || record.error === "Not authorized");
        });
        if (!recoverable) return { kind: "limited" as const };
        tx.update(recoverable.ref, { status: "superseded", authorizationRetryUsed: true, updatedAt: now });
        recoveredAuthorization = true;
      } else {
        tx.set(monthRef, { used: used + 1, month }, { merge: true });
        tx.set(globalRef, { used: global + 1, month }, { merge: true });
      }
      tx.create(deploymentRef, {
        userId: decodedToken.uid, projectId: requestedProjectId, slug: projectSlug, name: projectName,
        status: "deploying", deploymentUrl: null, deploymentId: null, error: null,
        authorizationRetryUsed: recoveredAuthorization,
        createdAt: now, updatedAt: now,
      });
      tx.update(projectRef, { slug: projectSlug, deploymentStatus: "deploying", deploymentError: null, updatedAt: now });
      return { kind: "reserved" as const, plan: pro ? "pro" : "free" };
    });
    if (reservation.kind === "forbidden") return NextResponse.json({ error: "Project access denied." }, { status: 403 });
    if (reservation.kind === "limited") return NextResponse.json({ error: "Monthly hosting attempt limit reached. Download HTML instead." }, { status: 429 });
    if (reservation.kind === "existing") {
      const record = reservation.data;
      if (record?.status === "live" && typeof record.deploymentUrl === "string" &&
          /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(record.deploymentUrl)) {
        return NextResponse.json({ success: true, url: record.deploymentUrl, projectId: requestedProjectId, deploymentId: record.deploymentId });
      }
      return NextResponse.json({ error: "This website version already has a deployment attempt. Check its status or export HTML." }, { status: 409 });
    }
    deploymentRecordId = deploymentRef.id;

    const deploymentResponse = await vercelRequest(
      getConfiguredVercelPath("/v13/deployments?skipAutoDetectionConfirmation=1&forceNew=1"),
      token,
      {
        method: "POST",
        body: JSON.stringify({
          name: siteProjectName,
          project: configuredProjectId,
          // Omit target: Vercel defaults to a preview deployment, not production.
          files: [{ file: "index.html", data: html }],
        }),
      }
    );

    const deploymentText = await deploymentResponse.text();
    let data: any;

    try {
      data = JSON.parse(deploymentText);
    } catch {
      await updateDeploymentRecord(deploymentRecordId, { status: "failed", error: "Vercel returned an invalid response." });
      if (projectId) await updateProjectDeployment(projectId, authenticatedUid!, { deploymentStatus: "failed", deploymentError: "Vercel returned an invalid response." });
      return NextResponse.json({ error: `Vercel returned an invalid response (${deploymentResponse.status}).` }, { status: 502 });
    }

    if (!deploymentResponse.ok) {
      const authorization = deploymentResponse.status === 401 || deploymentResponse.status === 403;
      const message = authorization ? "Website hosting authorization failed. The hosting administrator must verify the Vercel connection." : "Website hosting provider rejected the deployment. Your HTML is still available to export.";
      console.warn("ForgeAI hosting request rejected", { status: deploymentResponse.status });
      await updateDeploymentRecord(deploymentRecordId, { status: "failed", error: message, errorCode: authorization ? "provider_authorization" : "provider_rejected" });
      if (projectId) await updateProjectDeployment(projectId, authenticatedUid!, { deploymentStatus: "failed", deploymentError: message });
      return NextResponse.json({ error: message }, { status: 502 });
    }

    const readyUrl = (result: { readyState?: string; url?: unknown }) =>
      result.readyState === "READY" && typeof result.url === "string" && /^[a-z0-9-]+\.vercel\.app$/i.test(result.url)
        ? `https://${result.url}` : null;
    let deploymentUrl = readyUrl(data);

    if (!deploymentUrl && data.id) {
      for (let i = 0; i < 10; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const statusResponse = await vercelRequest(getConfiguredVercelPath(`/v13/deployments/${encodeURIComponent(data.id)}`), token);
        if (!statusResponse.ok) continue;
        const statusData = await statusResponse.json();
        data = statusData;
        deploymentUrl = readyUrl(statusData);
        if (deploymentUrl) break;
        if (["ERROR", "CANCELED"].includes(statusData.readyState)) {
          data = statusData;
          break;
        }
      }
    }

    if (!deploymentUrl) {
      const deploymentError = data.readyState === "ERROR"
        ? "Vercel failed to build the deployment."
        : "Vercel accepted the deployment but did not return a usable URL yet.";
      await updateDeploymentRecord(deploymentRecordId, { status: "failed", deploymentId: data.id || null, error: deploymentError });
      if (projectId) await updateProjectDeployment(projectId, authenticatedUid!, { deploymentStatus: "failed", deploymentId: data.id || null, deploymentError });
      return NextResponse.json({ error: deploymentError, deploymentId: data.id || null, readyState: data.readyState || data.status || null }, { status: 502 });
    }

    // Commit canonical metadata together, rechecking ownership in case the
    // project was deleted or replaced while the hosting provider was building.
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(projectRef);
      if (!snapshot.exists || snapshot.data()?.userId !== decodedToken.uid) {
        throw new Error("Project ownership changed during deployment.");
      }
      const updatedAt = new Date().toISOString();
      transaction.update(deploymentRef, {
        status: "live", deploymentId: data.id || null, deploymentUrl, error: null, updatedAt,
      });
      transaction.update(projectRef, {
        slug: projectSlug, deploymentStatus: "live", deploymentId: data.id || null,
        deploymentUrl, deploymentError: null, updatedAt,
      });
    });

    return NextResponse.json({
      success: true,
      url: deploymentUrl,
      deploymentId: data.id || null,
      readyState: data.readyState || data.status || null,
      projectId,
      slug: projectSlug,
      deploymentRecordId,
      plan: reservation.plan,
    });
  } catch (error) {
    console.error("DEPLOY API ERROR:", {
      projectId,
      deploymentRecordId,
      message: error instanceof Error ? error.message : "Unknown error",
      name: error instanceof Error ? error.name : undefined,
    });

    if (deploymentRecordId) {
      await updateDeploymentRecord(deploymentRecordId, {
        status: "failed",
        error: error instanceof Error && error.name === "AbortError" ? "Deployment service timed out." : "Unable to deploy the website.",
      });
    }

    if (projectId && authenticatedUid) {
      await updateProjectDeployment(projectId, authenticatedUid, {
        deploymentStatus: "failed",
        deploymentError: error instanceof Error && error.name === "AbortError" ? "Deployment service timed out." : "Unable to deploy the website.",
      });
    }

    return NextResponse.json(
      { error: error instanceof Error && error.name === "AbortError" ? "Deployment service timed out." : "Unable to deploy the website." },
      { status: 500 }
    );
  }
}
