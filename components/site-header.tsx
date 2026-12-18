import Link from "next/link";

import { BrandLogo } from "@/components/brand-logo";

const NAV_LINK =
  "rounded-lg px-3 py-2 text-sm text-neutral-400 transition-colors hover:bg-white/5 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]";

/** Public-page chrome: logo lockup, one labelled nav, the same on every page. */
export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-white/10 bg-[#08090b]/85 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
        <BrandLogo markClassName="h-7 w-7" />
        <nav aria-label="Primary" className="flex items-center gap-1">
          <div className="hidden items-center gap-1 md:flex">
            <Link className={NAV_LINK} href="/#features">
              Product
            </Link>
            <Link className={NAV_LINK} href="/#example">
              Example
            </Link>
            <Link className={NAV_LINK} href="/blog">
              Notes
            </Link>
          </div>
          <Link
            href="/sign-in"
            className="ml-1 rounded-full border border-white/15 bg-white/5 px-4 py-2 text-sm font-medium text-white transition-colors hover:border-white/25 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
          >
            Sign in
          </Link>
        </nav>
      </div>
    </header>
  );
}
