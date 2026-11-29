import Link from "next/link";

/** Public-page chrome: one wordmark, one labelled nav, the same on every page. */
export function SiteHeader() {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <Link
        className="text-sm font-semibold uppercase tracking-wide text-orange-700"
        href="/"
      >
        ContextForDev
      </Link>
      <nav aria-label="Primary" className="flex gap-4 text-sm font-medium">
        <Link className="hover:underline" href="/blog">
          Notes
        </Link>
        <Link className="hover:underline" href="/sign-in">
          Sign in
        </Link>
      </nav>
    </header>
  );
}
