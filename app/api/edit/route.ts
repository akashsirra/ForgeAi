import { reserveAiRequest } from "../../../lib/ai-usage";
import { requireAiUser } from "../../../lib/ai-auth";
import { groq } from "@ai-sdk/groq";
import { generateText } from "ai";
import { cleanHtml, hardenHtml, validateHtml } from "../../../lib/site-quality";

const MODELS = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
];

const SYSTEM_PROMPT = `
You are ForgeAI, an AI website editor.

You receive an existing HTML website and a user's editing instruction.

Modify ONLY what the user requests while preserving everything else.

Rules:
- Return ONLY the complete updated HTML document.
- Preserve existing design, CSS, JavaScript, links, buttons and functionality unless requested otherwise.
- If the user asks to change visible text, actually change it in the HTML.
- If the user says "change the title", identify the main visible page title, usually an h1.
- Do not create a new website from scratch.
- Do not remove existing content unnecessarily.
- Preserve mobile responsiveness and do not introduce horizontal overflow.
- Preserve functional mobile navigation and interactive controls.
- Preserve image fallbacks and accessibility attributes.
- Keep CSS inside <style>.
- Keep JavaScript inside <script>.
- Do not use Markdown.
- Do not use code fences.
- Do not explain anything outside the HTML.
`;

const REPAIR_PROMPT = `
You are ForgeAI's final website editor quality engineer.

Repair the supplied HTML while preserving the requested edit and the existing design.
Fix only structural or responsive problems that would make the website unreliable.
Return ONLY the complete updated HTML document.
`;

async function repairWithGroq(model: string, html: string, errors: string[]) {
  const result = await generateText({
    model: groq(model),
    maxOutputTokens: 12000,
    maxRetries: 0,
    system: REPAIR_PROMPT,
    prompt: `Quality issues:\n${errors.map((item) => `- ${item}`).join("\n")}\n\nHTML:\n${html}`,
  });

  return cleanHtml(result.text);
}

export async function POST(req: Request) {
  const identity = await requireAiUser(req);
  if (identity instanceof Response) return identity;

  try {
    const { html, instruction } = await req.json();

    if (!html || !instruction) {
      return Response.json(
        { error: "HTML and instruction are required." },
        { status: 400 }
      );
    }

    if (typeof html !== "string" || typeof instruction !== "string") {
      return Response.json({ error: "HTML and instruction must be text." }, { status: 400 });
    }

    if (html.length > 180000) {
      return Response.json({ error: "This website is too large to edit in one request." }, { status: 413 });
    }

    if (instruction.length > 4000) {
      return Response.json({ error: "Editing instruction is too long. Keep it under 4000 characters." }, { status: 400 });
    }

    if (!process.env.GROQ_API_KEY) {
      return Response.json(
        { error: "GROQ_API_KEY is not available to the server." },
        { status: 500 }
      );
    }

    const limited = await reserveAiRequest(identity.uid);
    if (limited) return limited;

    // Bound provider calls including fallback and repair attempts.
    let remainingCalls = 3;
    const call = async <T,>(work: () => Promise<T>): Promise<T> => {
      if (remainingCalls <= 0) throw new Error("AI request call budget exhausted.");
      remainingCalls--;
      return work();
    };
    let rateLimited = false;
    const reportFailure = (model: string, error: unknown) => {
      const status = typeof error === "object" && error !== null && "statusCode" in error ? Number(error.statusCode) : 0;
      rateLimited ||= status === 429;
      // Never log provider response objects, which can contain prompts or request headers.
      console.warn("ForgeAI provider attempt failed", { model, status: status || undefined, kind: status === 429 ? "rate_limit" : "provider_or_quality" });
    };

    for (const model of MODELS) {
      if (remainingCalls <= 0) break;
      try {
        console.log(`ForgeAI edit trying model: ${model}`);

        const result = await call(() => generateText({
          model: groq(model),
          maxOutputTokens: 12000,
    maxRetries: 0,
          system: SYSTEM_PROMPT,
          prompt: `
EXISTING WEBSITE:
${html}

USER EDITING REQUEST:
${instruction}
`,
        }));

        let updatedHtml = hardenHtml(result.text);
        let quality = validateHtml(updatedHtml);

        if (!quality.valid) {
          console.log(`ForgeAI edit repair required: ${quality.errors.join(", ")}`);
          updatedHtml = hardenHtml(await call(() => repairWithGroq(model, updatedHtml, quality.errors)));
          quality = validateHtml(updatedHtml);
        }

        if (quality.valid && updatedHtml.toLowerCase().includes("<html")) {
          console.log(`ForgeAI edit success: ${model}`);
          return Response.json({
            html: updatedHtml,
            model,
            qualityChecked: true,
            qualityWarnings: quality.warnings,
          });
        }

        reportFailure(model, new Error("Invalid HTML"));
      } catch (error) {
        reportFailure(model, error);
      }
    }

    return Response.json(
      {
        error: rateLimited ? "The AI provider is temporarily busy. Please try again in about a minute." : "ForgeAI could not complete this edit. Please try again.",

      },
      { status: rateLimited ? 429 : 503, ...(rateLimited ? { headers: { "Retry-After": "60" } } : {}) }
    );
  } catch (error) {
    console.error("FORGEAI EDIT ERROR");

    return Response.json(
      {
        error: "AI editing failed. Please try again.",
      },
      { status: 500 }
    );
  }
}
