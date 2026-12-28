import type { MetadataRoute } from "next";
import { SITE } from "@/lib/constants";

/**
 * AI / LLM crawlers and AI training agents. robots.txt is voluntary, so this
 * is a stated policy plus a deterrent, not an access control (the edge and
 * middleware enforce the actual block). Normal search engines (Googlebot,
 * Bingbot, DuckDuckBot, Applebot) are not listed here and stay allowed.
 */
export const AI_CRAWLERS = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-Web",
  "Claude-SearchBot",
  "Claude-User",
  "anthropic-ai",
  "CCBot",
  "Google-Extended",
  "Bytespider",
  "PerplexityBot",
  "Perplexity-User",
  "Amazonbot",
  "FacebookBot",
  "Meta-ExternalAgent",
  "meta-externalagent",
  "Applebot-Extended",
  "cohere-ai",
  "Diffbot",
  "omgili",
  "YouBot",
  "DuckAssistBot",
  "MistralAI-User",
  "Timpibot",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: ["/api/"] },
      ...AI_CRAWLERS.map((userAgent) => ({ userAgent, disallow: "/" })),
    ],
    sitemap: `${SITE.url}/sitemap.xml`,
    host: SITE.url,
  };
}
