import { GLOBAL } from "../_lib/site";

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
    "Disallow: /dashboard",
    "",
    ...AI_CRAWLERS.flatMap((ua) => [`User-agent: ${ua}`, "Disallow: /", ""]),
    `Sitemap: ${GLOBAL.url}/sitemap.xml`,
    `Host: ${GLOBAL.url}`,
    "",
  ].join("\n");
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
