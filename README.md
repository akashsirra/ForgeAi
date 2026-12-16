# ⚒️ ForgeAI

**Turn an idea into a polished website with AI.**

ForgeAI transforms natural-language ideas into complete, responsive websites and lets you refine them with simple follow-up instructions.

## 🚀 Live Demo

https://forgeai-dun.vercel.app

## ✨ Features

- 🤖 AI website generation
- ✏️ AI-powered website editing
- 👀 Live preview
- ↩️ Undo / Redo
- ☁️ Cloud project saving
- 🔐 Firebase authentication
- 📱 Responsive websites
- ⚡ Next.js + TypeScript
- 🧠 Groq-powered AI

## 🧠 How It Works

**Idea → AI → Website → Edit → Deploy**

Describe what you want, let ForgeAI generate the website, preview it instantly, then refine it using natural-language instructions.

## 🛠️ Tech Stack

Next.js • React • TypeScript • Tailwind CSS • Groq • AI SDK • Firebase • Vercel

## 🎯 Vision

ForgeAI makes website creation as simple as describing what you want.

No complicated design tools. Just describe it and build.

## ⭐ Support

If you like ForgeAI, consider giving the repository a ⭐ on GitHub.

Built with ⚒️ by Akash Sirra

## Operational safeguards

- Sign in is required for generation and editing. The server reserves a shared daily allowance of 10 requests per user by default (UTC); configure `FORGEAI_DAILY_AI_LIMIT` to change it. Failed provider attempts may consume a reservation. This is not a global spend cap.
- Before releasing, verify the live Firestore rules deny all client reads and writes under `/aiUsage/{document=**}` and prevent users from altering billing entitlements or other users' projects. Firebase Admin manages counters via transactions. Do not deploy permissive catch-all rules.
- Download HTML works independently of hosting. Generated HTML is untrusted; inspect it before publishing or opening it outside the sandbox.
- Hosted deployment requires a dedicated, static-only Vercel project with no application secrets, separate from the builder. Set `FORGEAI_BUILDER_PROJECT_ID` to the builder ID and `FORGEAI_SITE_PROJECT_ID` / `FORGEAI_SITE_PROJECT_NAME` to the reviewed hosting project. Without a separate configuration, the deployment API refuses the request. Only preview URLs are returned, after Vercel reports READY. Preview access depends on the project's deployment protection settings. No paid resources should be enabled without owner approval.
- Test with `node --test tests/*.test.cjs` and `npm run build`.

### Additional release controls

- Default global AI request budget: 20 per UTC day across all accounts; each accepted request has at most three provider calls, including repairs and fallback, with SDK retries disabled. This is a request ceiling, not a monetary cap. Provider billing limits must be reviewed separately.
- Hosting attempts are reserved atomically: one per free user per UTC month, ten per verified Pro user, and twenty globally. Identical project/content/month requests return the existing successful URL or reject the duplicate. Failed attempts are counted and not automatically refunded; review stuck attempts administratively. These conservative defaults are provisional, not a published pricing commitment.
- Stripe checkout remains disabled unless explicitly enabled after testing. Pro access requires the configured live price, verified subscription status and unexpired period. Webhook events reconcile against Stripe and are deduplicated in Firestore. Replacement subscriptions need manual account migration review. Verify payment lifecycle and existing users before enabling billing.
- Keep all client access denied for aiGlobalUsage, deploymentUsage, deploymentGlobalUsage and stripeEvents; default-deny rules cover these collections. The phase-two rules are not deployed. Apply only after emulator tests and compatible frontend rollout.
