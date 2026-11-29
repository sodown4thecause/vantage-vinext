import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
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
