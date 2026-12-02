import type { Metadata } from "next";
import Link from "next/link";

import { SiteHeader } from "@/components/site-header";

const TITLE = "Pricing";
const DESCRIPTION =
  "ContextForDev is in a free, invite-only pilot: no paid plans and no checkout during the pilot.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/pricing" },
};

/**
 * Free-pilot mode (docs/cutover.md): checkout stays off and this page must
 * not offer it. The honest answer to "what does it cost?" is the pilot state,
 * not a plan grid — paid plans arrive with the separately approved launch.
 */
export default function PricingPage() {
  return (
    <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
      <div className="mx-auto flex max-w-2xl flex-col gap-10">
        <SiteHeader />
        <section className="flex flex-col gap-4">
          <p className="text-sm font-semibold uppercase tracking-wide text-orange-700">
            Pricing
          </p>
          <h1 className="text-4xl font-semibold leading-tight">
            Free while we pilot.
          </h1>
          <p className="text-lg leading-8 text-slate-700">
            ContextForDev is in a free pilot: invite-only, and every workspace
            gets the same thing — watchlists over explicitly permitted developer
            forums, evidence with citations, and reply drafts that a human
            reviews and sends. It never posts for you.
          </p>
          <p className="text-lg leading-8 text-slate-700">
            There are no paid plans during the pilot and checkout is disabled.
            If you are waiting on pricing news, the{" "}
            <Link className="font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-600" href="/blog">
              notes
            </Link>{" "}
            are where we will publish it.
          </p>
          <Link
            className="w-fit rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-600"
            href="/sign-in"
          >
            Sign in with an email code
          </Link>
        </section>
      </div>
    </main>
  );
}
