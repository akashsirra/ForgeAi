import { NextResponse } from "next/server";

export async function GET() {
  const configured = {
    ai: Boolean(process.env.OPENAI_API_KEY || process.env.GROQ_API_KEY),
    deployment: Boolean(process.env.VERCEL_TOKEN && process.env.FORGEAI_BUILDER_PROJECT_ID &&
      process.env.FORGEAI_SITE_PROJECT_ID && process.env.FORGEAI_SITE_PROJECT_NAME &&
      process.env.FORGEAI_BUILDER_PROJECT_ID !== process.env.FORGEAI_SITE_PROJECT_ID),
    billing: Boolean(
      process.env.STRIPE_SECRET_KEY &&
        process.env.STRIPE_PRICE_ID &&
        process.env.STRIPE_WEBHOOK_SECRET &&
        process.env.STRIPE_BILLING_ENABLED === "true" && process.env.NEXT_PUBLIC_APP_URL
    ),
    auth: Boolean(
      process.env.FIREBASE_PROJECT_ID &&
        process.env.FIREBASE_CLIENT_EMAIL &&
        process.env.FIREBASE_PRIVATE_KEY
    ),
  };

  // Export and generation remain available without hosted deployment.
  const healthy = configured.ai && configured.auth;

  return NextResponse.json(
    {
      ok: healthy,
      service: "forgeai",
      version: "0.1.0",
      configured,
      timestamp: new Date().toISOString(),
    },
    {
      status: healthy ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    }
  );
}
