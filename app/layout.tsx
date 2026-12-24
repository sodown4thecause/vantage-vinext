import type { Metadata, Viewport } from "next";

import { isProductionSite, siteUrl } from "@/lib/site";
import "./globals.css";

const DESCRIPTION =
  "Find developer conversations worth joining. Inspect the original evidence before you decide whether to reply.";

export const metadata: Metadata = {
  // Single source of truth for canonical and Open Graph URLs across /,
  // /pricing, /blog, /blog/[slug], sitemap.xml, robots.txt, RSS, and llms.txt.
  metadataBase: new URL(siteUrl()),
  title: "ContextForDev",
  description: DESCRIPTION,
  applicationName: "ContextForDev",
  ...(isProductionSite() ? {} : { robots: { index: false, follow: false } }),
  icons: {
    icon: [{ url: "/favicon.svg", type: "image/svg+xml" }],
    shortcut: "/favicon.ico",
  },
  openGraph: {
    type: "website",
    siteName: "ContextForDev",
    title: "ContextForDev",
    description: DESCRIPTION,
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "ContextForDev — Find developer conversations worth joining",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "ContextForDev",
    description: DESCRIPTION,
    images: ["/og-image.png"],
  },
};

export const viewport: Viewport = {
  themeColor: "#08090b",
  colorScheme: "dark",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
