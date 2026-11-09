import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Vantage",
  description:
    "The GTM workspace for dev tools: ranked conversations, grounded drafts, and four agentic lanes — GTM, SEO, GEO and Content.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
