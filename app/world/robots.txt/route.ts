import { WORLD } from "../_lib/world";

export const dynamic = "force-static";

/** AI / LLM crawlers that are asked not to copy this site. Search engines stay allowed. */
const AI_CRAWLERS = [
  "GPTBot", "OAI-SearchBot", "ChatGPT-User",
  "ClaudeBot", "Claude-Web", "Claude-SearchBot", "Claude-User", "anthropic-ai",
  "CCBot", "Google-Extended", "Bytespider",
  "PerplexityBot", "Perplexity-User", "Amazonbot",
  "FacebookBot", "Meta-ExternalAgent", "meta-externalagent",
  "Applebot-Extended", "cohere-ai", "Diffbot", "DuckAssistBot",
];

export function GET() {
  const body = [
    "User-agent: *",
    "Allow: /",
    "Disallow: /api/",

    "",
    ...AI_CRAWLERS.flatMap((ua) => [`User-agent: ${ua}`, "Disallow: /", ""]),
    `Sitemap: ${WORLD.url}/sitemap.xml`,
    `Host: ${WORLD.url}`,
    "",
  ].join("\n");
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
