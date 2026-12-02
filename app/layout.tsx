import type { Metadata } from "next";
import "./globals.css";

/**
 * Absolute origin the metadata pipeline resolves relative canonical and
 * Open Graph URLs against (issue #96 review P1: the built head must not ship
 * crawler-breaking relative launch URLs). Env-sourced so a future deploy can
 * repoint link previews without a code change. Only http(s) qualifies: a
 * mailto:/data: value parses via `new URL` but is not a web origin, so it is
 * rejected like an unparseable one. An invalid value falls back to the
 * production origin instead of throwing: this runs at module scope in the
 * root layout, and a throw there would 500 every route.
 */
function siteMetadataBase(): URL {
  const configured =
    process.env.SITE_URL?.trim() || process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol === "http:" || url.protocol === "https:") {
        return url;
      }
      console.warn(
        `Ignoring non-http(s) SITE_URL/NEXT_PUBLIC_SITE_URL ${JSON.stringify(configured)}; using https://contextfor.dev`,
      );
    } catch {
      console.warn(
        `Ignoring invalid SITE_URL/NEXT_PUBLIC_SITE_URL ${JSON.stringify(configured)}; using https://contextfor.dev`,
      );
    }
  }
  return new URL("https://contextfor.dev");
}

export const metadata: Metadata = {
  metadataBase: siteMetadataBase(),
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
