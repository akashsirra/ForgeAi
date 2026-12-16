import { getAdminDb } from "./firebase-admin";

export function dailyAiLimit(value = process.env.FORGEAI_DAILY_AI_LIMIT): number {
  if (!value) return 10;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 100 ? parsed : 10;
}

export function globalAiLimit(value = process.env.FORGEAI_GLOBAL_DAILY_AI_LIMIT): number {
  if (!value) return 20;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 1000 ? parsed : 20;
}

// A shared UTC-day budget for generation and editing. Transactions prevent
// parallel requests from exceeding the same user's quota.
export async function reserveAiRequest(uid: string): Promise<Response | null> {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const limit = dailyAiLimit();
    const db = getAdminDb();
    const ref = db.collection("aiUsage").doc(uid).collection("days").doc(day);
    const globalRef = db.collection("aiUsage").doc("global-budget-v1").collection("days").doc(day);
    const allowed = await db.runTransaction(async (transaction) => {
      const [snapshot, globalSnapshot] = await Promise.all([transaction.get(ref), transaction.get(globalRef)]);
      const used = snapshot.data()?.used ?? 0;
      const total = globalSnapshot.data()?.used ?? 0;
      if (!Number.isSafeInteger(used) || used < 0 || used >= limit ||
          !Number.isSafeInteger(total) || total < 0 || total >= globalAiLimit()) return false;
      transaction.set(ref, { used: used + 1, day }, { merge: true });
      transaction.set(globalRef, { used: total + 1, day }, { merge: true });
      return true;
    });
    if (!allowed) {
      const tomorrow = new Date();
      tomorrow.setUTCHours(24, 0, 0, 0);
      const retry = Math.max(1, Math.ceil((tomorrow.getTime() - Date.now()) / 1000));
      return Response.json({ error: "Daily AI request limit reached. Try again tomorrow (UTC)." },
        { status: 429, headers: { "Retry-After": String(retry) } });
    }
    return null;
  } catch {
    return Response.json({ error: "AI usage verification is unavailable. Please try again." }, { status: 503 });
  }
}
