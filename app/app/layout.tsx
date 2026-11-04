import type { Metadata, Viewport } from "next";
import { RegisterSw } from "./_components/RegisterSw";

const TITLE = "Loadit — wallet";
const DESC = "Load cash into USDC you control, and cash out again, at a licensed cash network. Non-custodial.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESC,
  manifest: "/app/manifest.webmanifest",
  alternates: { canonical: "/app" },
  openGraph: { title: TITLE, description: DESC, url: "/app", siteName: "Loadit", type: "website" },
  twitter: { card: "summary", title: TITLE, description: DESC },
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "Loadit" },
  icons: { apple: "/apple-icon.png" },
  other: { "mobile-web-app-capable": "yes" },
};

export const viewport: Viewport = {
  themeColor: "#04060B",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
};

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-[100dvh] bg-void text-white">
      <RegisterSw />
      {children}
    </div>
  );
}
