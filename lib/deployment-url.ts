// ForgeAI's deploy API returns the project root of a Vercel deployment.
const FORGE_DEPLOYMENT_URL = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app\/?$/i;

export function verifiedDeploymentUrl(value: unknown): string | null {
  if (typeof value !== "string" || value !== value.trim() || !FORGE_DEPLOYMENT_URL.test(value)) {
    return null;
  }

  return new URL(value).href;
}
