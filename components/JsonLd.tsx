"use client";

import { usePathname } from "next/navigation";
import { buildJsonLd } from "@/lib/seo";

/**
 * Injects the marketing site's structured data for rich results. Rendered on
 * the server as well (usePathname is available during SSR), so crawlers see
 * it in the HTML. Skipped on the wallet (/app), which is noindex and must not
 * carry marketing or HQ copy.
 */
export function JsonLd() {
  const pathname = usePathname();
  if (pathname === "/app" || pathname?.startsWith("/app/")) return null;
  return (
    <script
      type="application/ld+json"
      // Structured data is trusted, build-time content.
      dangerouslySetInnerHTML={{ __html: JSON.stringify(buildJsonLd()) }}
    />
  );
}
