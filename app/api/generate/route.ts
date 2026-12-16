import { reserveAiRequest } from "../../../lib/ai-usage";
import { requireAiUser } from "../../../lib/ai-auth";
import { groq } from "@ai-sdk/groq";
import { generateText } from "ai";
import { cleanHtml, hardenHtml, validateHtml } from "../../../lib/site-quality";

const ASTRA_MODEL = process.env.OPENAI_MODEL || "gpt-6-astra";
const GROQ_MODELS = ["openai/gpt-oss-120b", "openai/gpt-oss-20b"];

const SYSTEM_PROMPT = `
You are ForgeAI, a senior product designer and frontend engineer building a real website for a real user.

Create a distinctive, polished, production-quality standalone website from the user's idea.

Design requirements:
- Understand the website type, audience, goal, brand personality, visual direction, sections, and primary CTA before designing.
- Make the design specific to the user's idea. Never use a generic SaaS template.
- Choose typography, colors, spacing, composition, imagery, borders, shadows, and interactions that fit the brand.
- Avoid generic purple gradients, excessive glassmorphism, repetitive cards, meaningless statistics, fake testimonials, fake awards, fake customers, and huge empty areas.
- Use realistic, specific copy. Never use Lorem ipsum.
- Never invent facts, certifications, partnerships, reviews, statistics, or claims.
- Make the first viewport visually complete and useful; do not leave a giant empty hero area.
- Design mobile-first for phones, then enhance for tablets and desktop.
- Navigation must never create horizontal overflow on small screens. Use a functional collapse/menu pattern when appropriate.
- Avoid fixed desktop widths. Prefer max-width, percentages, flex/grid minmax, intrinsic sizing, and clamp().
- Use semantic accessible HTML, readable contrast, visible focus states, and comfortable touch targets.
- Every interactive control that looks functional must actually work with small, self-contained JavaScript when needed.
- Do not create a hamburger button that does nothing: mobile navigation must open/close and close after selecting a link.
- Do not place decorative or oversized text behind hero headings. Keep hero content layered cleanly with deliberate z-index and spacing.
- Do not use an image element as the only source of important hero text or layout. Hero text must remain readable if every remote asset fails.
- Prefer inline SVG/CSS visuals, gradients, shapes, patterns, or resilient local-style compositions for hero backgrounds. These must still look intentional without network access.
- If using remote images, use normal HTTPS image URLs only, meaningful alt text, lazy loading, decoding=async, object-fit, and a graceful onerror fallback. Never rely on an external image for the page's visual identity.
- A broken image must never expose a giant alt-text string over the design. Give image containers a deliberate fallback background and keep alt text concise.
- Avoid image URLs that are likely to require JavaScript, cookies, API keys, hotlink permission, or unstable query parameters.
- Do not depend on npm packages, frameworks, React, Tailwind, or Next.js inside the generated website.
- The website must work inside an iframe using srcDoc.
- Keep CSS inside <style> and JavaScript inside <script>.
- Keep important content within the viewport and avoid accidental overlap at common phone widths (320px, 360px, 390px, 430px).
- Use fluid type with clamp() where appropriate and make cards/content naturally wrap.
- Return ONLY a complete standalone HTML document beginning with <!DOCTYPE html>.
- Include html, head, charset, viewport, and body.
- Do not return Markdown, code fences, explanations, or analysis.
`;

const REPAIR_PROMPT = `
You are ForgeAI's final website quality engineer and visual polish specialist.

Repair the supplied standalone HTML without changing its core concept, branding, or content.

Mandatory checks:
- complete valid HTML document with <!DOCTYPE html>
- viewport metadata
- no Markdown/code fences
- no horizontal page overflow on narrow screens
- responsive navigation and controls
- functional mobile menu when a hamburger/menu control exists
- no unnecessarily fixed desktop widths
- readable contrast
- visible keyboard focus states
- comfortable mobile touch targets
- meaningful concise alt text for images
- no broken-image-looking hero or giant empty/grey placeholder area
- no giant alt text or image fallback text covering other content
- external images must have a graceful visual fallback
- important hero content must remain visually complete if images fail
- buttons and important links must work or have a sensible target
- remove accidental overlapping decorative text
- preserve the original design intent; do not turn it into a generic template

For remote images, make the fallback visual intentional and use an onerror handler that swaps to a safe inline SVG/data image rather than leaving a broken image icon or visible oversized alt text.

Return ONLY the repaired complete HTML document beginning with <!DOCTYPE html>.
`;

function extractOpenAIText(data: any): string {
  if (typeof data?.output_text === "string") return data.output_text;

  const chunks: string[] = [];
  for (const item of Array.isArray(data?.output) ? data.output : []) {
    for (const content of Array.isArray(item?.content) ? item.content : []) {
      if (typeof content?.text === "string") chunks.push(content.text);
    }
  }

  return chunks.join("\n").trim();
}

async function generateWithAstra(instructions: string, prompt: string) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY is not configured");

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: ASTRA_MODEL,
      reasoning: { effort: process.env.OPENAI_REASONING_EFFORT || "high" },
      max_output_tokens: 12000,
      instructions,
      input: prompt,
    }),
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.error?.message || `OpenAI request failed (${response.status})`);
  }

  const text = extractOpenAIText(data);
  if (!text) throw new Error("OpenAI returned no text output");
  return cleanHtml(text);
}

async function generateWithGroq(model: string, instructions: string, prompt: string) {
  const result = await generateText({
    model: groq(model),
    maxOutputTokens: 12000,
    maxRetries: 0,
    system: instructions,
    prompt,
  });

  return cleanHtml(result.text);
}

async function repairHtmlWithAstra(html: string, errors: string[]) {
  return generateWithAstra(
    REPAIR_PROMPT,
    `Quality-control failures:\n${errors.map((item) => `- ${item}`).join("\n")}\n\nHTML to repair:\n${html}`
  );
}

async function repairHtmlWithGroq(model: string, html: string, errors: string[]) {
  return generateWithGroq(
    model,
    REPAIR_PROMPT,
    `Quality-control failures:\n${errors.map((item) => `- ${item}`).join("\n")}\n\nHTML to repair:\n${html}`
  );
}

async function qualityPipeline(
  generate: () => Promise<string>,
  repair: (html: string, errors: string[]) => Promise<string>
) {
  const originalHtml = hardenHtml(await generate());
  const originalQuality = validateHtml(originalHtml);

  if (originalQuality.valid) {
    return {
      html: originalHtml,
      qualityChecked: true,
      warnings: originalQuality.warnings,
    };
  }

  console.warn("ForgeAI quality repair required:", originalQuality.errors);

  // One repair at most, reserving the third call for a different model.
  const repairedHtml = hardenHtml(await repair(originalHtml, originalQuality.errors));
  const repairedQuality = validateHtml(repairedHtml);

  if (repairedQuality.valid) {
    return { html: repairedHtml, qualityChecked: true, warnings: repairedQuality.warnings };
  }

  throw new Error("HTML quality control failed: " + repairedQuality.errors.join(", "));
}

export async function POST(req: Request) {
  const identity = await requireAiUser(req);
  if (identity instanceof Response) return identity;

  try {
    const body = await req.json();
    const prompt = body?.prompt;

    if (!prompt || typeof prompt !== "string") {
      return Response.json({ error: "Please provide a prompt." }, { status: 400 });
    }
    if (prompt.length > 6000) {
      return Response.json({ error: "Prompt is too long. Keep it under 6000 characters." }, { status: 400 });
    }
    if (!process.env.OPENAI_API_KEY && !process.env.GROQ_API_KEY) {
      return Response.json(
        { error: "No AI provider is configured. Add OPENAI_API_KEY or GROQ_API_KEY on the server." },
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

    if (process.env.OPENAI_API_KEY) {
      try {
        console.log(`ForgeAI using ${ASTRA_MODEL}`);
        const result = await qualityPipeline(
          () => call(() => generateWithAstra(SYSTEM_PROMPT, prompt)),
          (html, errors) => call(() => repairHtmlWithAstra(html, errors))
        );

        return Response.json({
          html: result.html,
          model: ASTRA_MODEL,
          qualityChecked: result.qualityChecked,
          qualityWarnings: result.warnings,
          provider: "openai",
        });
      } catch (error) {
        reportFailure(ASTRA_MODEL, error);
      }
    }

    if (!process.env.GROQ_API_KEY) {
      return Response.json(
        {
          error: "ForgeAI's primary AI provider failed and no Groq fallback is configured.",

        },
        { status: 503 }
      );
    }

    for (const model of GROQ_MODELS) {
      if (remainingCalls <= 0) break;
      try {
        console.log(`ForgeAI fallback model: ${model}`);
        const result = await qualityPipeline(
          () => call(() => generateWithGroq(model, SYSTEM_PROMPT, prompt)),
          (html, errors) => call(() => repairHtmlWithGroq(model, html, errors))
        );

        return Response.json({
          html: result.html,
          model,
          qualityChecked: result.qualityChecked,
          qualityWarnings: result.warnings,
          provider: "groq",
        });
      } catch (error) {
        reportFailure(model, error);
      }
    }

    return Response.json(
      {
        error: rateLimited ? "The AI provider is temporarily busy. Please try again in about a minute." : "ForgeAI could not produce a complete website this time. Please try again.",

      },
      { status: rateLimited ? 429 : 503, ...(rateLimited ? { headers: { "Retry-After": "60" } } : {}) }
    );
  } catch (error) {
    console.error("FORGEAI API ERROR");
    return Response.json(
      { error: "AI generation failed. Please try again." },
      { status: 500 }
    );
  }
}
