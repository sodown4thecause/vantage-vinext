import Link from "next/link";

import { BrandLogo } from "@/components/brand-logo";

const FOOTER_LINK =
  "w-fit text-sm text-neutral-400 transition-colors hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]";

/** Shared public footer: brand, real destinations and the product's guardrails. */
export function SiteFooter() {
  return (
    <footer className="border-t border-white/10 bg-[#08090b]">
      <div className="mx-auto grid max-w-6xl gap-10 px-5 py-12 sm:px-8 md:grid-cols-[1.4fr_1fr_1fr]">
        <div className="flex flex-col items-start gap-4">
          <BrandLogo markClassName="h-8 w-8" />
          <p className="max-w-sm text-sm leading-6 text-neutral-400">
            Find developer conversations worth joining. Inspect the original
            evidence before you decide whether to reply.
          </p>
          <p className="text-xs text-neutral-500">
            Free invite-only pilot · Never posts for you.
          </p>
        </div>
        <nav aria-label="Footer" className="flex flex-col gap-3">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-neutral-500">
            Explore
          </p>
          <Link className={FOOTER_LINK} href="/#features">
            Product
          </Link>
          <Link className={FOOTER_LINK} href="/#example">
            Worked example
          </Link>
          <Link className={FOOTER_LINK} href="/blog">
            Notes
          </Link>
          <Link className={FOOTER_LINK} href="/sign-in">
            Sign in
          </Link>
        </nav>
        <div className="flex flex-col gap-3">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-neutral-500">
            Principles
          </p>
          <ul className="space-y-2 text-sm leading-6 text-neutral-400">
            <li>Evidence with citations</li>
            <li>Workspace-scoped research</li>
            <li>Human review before anything is sent</li>
          </ul>
        </div>
      </div>
      <div className="border-t border-white/10">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-5 py-5 text-xs text-neutral-500 sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <p>© 2026 ContextForDev. Built in public.</p>
          <p>contextfor.dev</p>
        </div>
      </div>
    </footer>
  );
}
