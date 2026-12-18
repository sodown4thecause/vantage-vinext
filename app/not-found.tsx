import Link from "next/link";

import { BrandLogo } from "@/components/brand-logo";

export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#08090b] px-5 text-center text-neutral-100">
      <div className="flex flex-col items-center gap-6">
        <BrandLogo markClassName="h-8 w-8" />
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-orange-400">
          404
        </p>
        <h1 className="text-3xl font-semibold tracking-[-0.03em] text-white sm:text-4xl">
          This page has moved on.
        </h1>
        <p className="max-w-md text-sm leading-7 text-neutral-400">
          The conversation may be elsewhere, but the evidence is still one click
          away.
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <Link
            href="/"
            className="rounded-full bg-orange-400 px-5 py-3 text-sm font-semibold text-neutral-950 transition-colors hover:bg-orange-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
          >
            Back to home
          </Link>
          <Link
            href="/blog"
            className="rounded-full border border-white/15 bg-white/5 px-5 py-3 text-sm font-medium text-white transition-colors hover:border-white/25 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
          >
            Read the notes
          </Link>
        </div>
      </div>
    </main>
  );
}
