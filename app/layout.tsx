import type { Metadata } from "next";

import { siteUrl } from "@/lib/site";
import "./globals.css";

export const metadata: Metadata = {
  // Single source of truth for canonical and Open Graph URLs across /,
  // /pricing, /blog, /blog/[slug], sitemap.xml, robots.txt, RSS, and llms.txt.
  metadataBase: new URL(siteUrl()),
  title: "ContextForDev",
  description:
    "Find developer conversations worth joining. Inspect the original evidence before you decide whether to reply.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
