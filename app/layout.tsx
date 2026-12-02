import type { Metadata } from "next";

import { siteUrl } from "@/lib/site";
import "./globals.css";

export const metadata: Metadata = {
  // Absolute base so every relative canonical and og:url on /pricing, /blog
  // and /blog/[slug] resolves to the same origin the XML surfaces serve.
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
