import { getAdminAuth } from "./firebase-admin";

export async function requireAiUser(request: Request): Promise<Response | { uid: string }> {
  const header = request.headers.get("authorization");
  if (!header?.startsWith("Bearer ") || !header.slice(7).trim()) {
    return Response.json({ error: "Sign in to use ForgeAI." }, { status: 401 });
  }

  let auth: ReturnType<typeof getAdminAuth>;
  try {
    auth = getAdminAuth();
  } catch {
    return Response.json({ error: "Authentication service is unavailable." }, { status: 503 });
  }

  try {
    const token = await auth.verifyIdToken(header.slice(7));
    return { uid: token.uid };
  } catch {
    return Response.json({ error: "Your session expired. Please sign in again." }, { status: 401 });
  }
}
