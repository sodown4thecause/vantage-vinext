import type { Metadata } from "next";
import Link from "next/link";

import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { visiblePlans } from "@/lib/billing/plans";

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
 * When checkout is explicitly enabled and fully configured, prices come from
 * the same server plan definition the checkout handler validates.
 */
export default function PricingPage() {
  const plans = visiblePlans(process.env);
  return (
    <div className="min-h-screen bg-[#08090b] text-neutral-100">
      <SiteHeader />
      <main className="mx-auto w-full max-w-3xl px-5 py-14 sm:px-8 sm:py-20">
        <section className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-white/[0.03] p-6 sm:p-10">
          <p className="text-sm font-semibold uppercase tracking-[0.18em] text-orange-400">
            Pricing
          </p>
          {plans.length === 0 ? (
            <>
              <h1 className="text-4xl font-semibold leading-tight tracking-[-0.03em] text-white sm:text-5xl">
                Free while we pilot.
              </h1>
              <p className="text-lg leading-8 text-neutral-300">
                ContextForDev is in a free pilot: invite-only, and every workspace
                gets the same thing — watchlists over explicitly permitted developer
                forums, evidence with citations, and reply drafts that a human
                reviews and sends. It never posts for you.
              </p>
              <p className="text-lg leading-8 text-neutral-400">
                There are no paid plans during the pilot and checkout is disabled.
                If you are waiting on pricing news, the{" "}
                <Link
                  className="font-medium text-orange-300 underline underline-offset-4 transition-colors hover:text-orange-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
                  href="/blog"
                >
                  notes
                </Link>{" "}
                are where we will publish it.
              </p>
              <Link
                className="w-fit rounded-full bg-orange-400 px-5 py-3 text-sm font-semibold text-neutral-950 transition-colors hover:bg-orange-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
                href="/sign-in"
              >
                Sign in with an email code
              </Link>
            </>
          ) : (
            <>
              <h1 className="text-4xl font-semibold leading-tight tracking-[-0.03em] text-white sm:text-5xl">
                Choose a paid plan.
              </h1>
              <p className="text-lg leading-8 text-neutral-300">
                Prices shown here are the amounts Polar checkout charges. Cancel at
                period end from the customer portal; access continues until the paid
                period ends.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                {plans.map((plan) => (
                  <div
                    key={plan.key}
                    className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-5"
                  >
                    <h2 className="text-xl font-semibold text-white">{plan.name}</h2>
                    <p className="text-3xl font-semibold text-white">
                      {plan.priceLabel}
                      <span className="text-base font-normal text-neutral-400">
                        {" "}
                        / {plan.interval}
                      </span>
                    </p>
                    <p className="text-sm leading-6 text-neutral-400">
                      {plan.currency} · Pro limits and features
                    </p>
                    <form method="post" action="/api/billing/checkout">
                      <input type="hidden" name="plan" value={plan.key} />
                      <button
                        type="submit"
                        className="w-full rounded-full bg-orange-400 px-4 py-2 text-sm font-semibold text-neutral-950 transition-colors hover:bg-orange-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
                      >
                        Choose {plan.name} — {plan.priceLabel}/{plan.interval}
                      </button>
                    </form>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
