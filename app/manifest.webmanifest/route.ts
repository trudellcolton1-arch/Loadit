import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { SITE } from "@/lib/constants";

export const dynamic = "force-dynamic";

/**
 * Site web-app manifest, chosen by host (loaditglobal.com gets Global copy;
 * loadit.net, load.money, load.club keep the consumer manifest). Served from a
 * route handler rather than the app/manifest.ts file convention so nested
 * layouts can point at their own manifest: the wallet at /app links
 * /app/manifest.webmanifest (scope /app) and must not inherit this one, or
 * "Add to Home Screen" from the wallet would install the marketing site.
 * loadit.world is rewritten to /world/manifest.webmanifest by middleware.
 */
export function GET() {
  const host = (headers().get("host") || "").toLowerCase().split(":")[0];
  const isGlobal = host === "loaditglobal.com" || host.endsWith(".loaditglobal.com");

  const manifest = {
    name: isGlobal ? "Loadit Global — GPS for money" : `${SITE.name} — ${SITE.tagline}`,
    short_name: isGlobal ? "Loadit Global" : SITE.name,
    description: isGlobal
      ? "Loadit Global is enterprise and developer routing infrastructure for value movement — GPS for money. Pre-launch."
      : SITE.description,
    start_url: "/",
    display: "standalone",
    background_color: "#04060B",
    theme_color: "#04060B",
    icons: [
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/apple-icon.png", sizes: "180x180", type: "image/png" },
    ],
  };
  return NextResponse.json(manifest, {
    headers: { "Content-Type": "application/manifest+json", "Cache-Control": "public, max-age=300" },
  });
}
