import type { Metadata } from "next";
import Link from "next/link";

import { ProductPreview } from "@/components/landing/product-preview";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";

const DESCRIPTION =
  "Find developer conversations worth joining. Inspect the original evidence before you decide whether to reply.";

// Same wording as the root metadata: launch claims the candidate demonstrates.
// Per-page canonical + Open Graph follow the /blog pattern; the hosted offer is
// contextfor.dev, so the landing page owns its own link-preview data.
export const metadata: Metadata = {
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    url: "/",
    title: "ContextForDev",
    description: DESCRIPTION,
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "ContextForDev — Find developer conversations worth joining",
      },
    ],
  },
};

const TRUST_POINTS = [
  "Original evidence cited",
  "Workspace-scoped research",
  "Human review before sending",
  "Never auto-posts",
];

const FEATURES = [
  {
    title: "Grounded in the original thread",
    body: "Read the source before you write. Every conversation keeps its citation, so you can check the question and the resolution yourself.",
    paths: [
      "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71",
      "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
    ],
  },
  {
    title: "Find the pattern, not just the post",
    body: "Recurring developer problems rise out of the noise. ContextForDev groups related threads and shows where a conversation is worth joining.",
    paths: [
      "M12 3v18",
      "M5 8l14 8",
      "M19 8 5 16",
    ],
  },
  {
    title: "Research lanes that stay focused",
    body: "GTM, SEO, GEO and Content each get their own workspace chat with scoped tools and the same evidence-first habits.",
    paths: [
      "M4 7h16",
      "M4 12h10",
      "M4 17h16",
      "M17 9l3 3-3 3",
    ],
  },
  {
    title: "You stay in control",
    body: "Drafts are text. Paid research asks first. Nothing is posted, replied to or messaged without a human deciding.",
    paths: [
      "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z",
      "m9 12 2 2 4-4",
    ],
  },
];

const STEPS = [
  {
    number: "01",
    title: "Watch permitted sources",
    body: "Collect from developer forums and public sources your workspace is configured to read, then dedupe and score for fit.",
  },
  {
    number: "02",
    title: "Inspect the evidence",
    body: "Open the original thread and check whether the question already has a resolution before forming an opinion.",
  },
  {
    number: "03",
    title: "Decide and draft",
    body: "Skip answered questions. Draft a reply worth posting, then review and send it yourself.",
  },
];

const FAQS = [
  {
    question: "Is ContextForDev free?",
    answer:
      "Yes. During the invite-only pilot, every workspace gets the same tools at no cost. Access is limited to invited workspaces while we learn from real use.",
  },
  {
    question: "Does it post or reply for me?",
    answer:
      "No. ContextForDev never posts, replies or messages anyone on your behalf. It drafts as text, and a human reviews and sends every response.",
  },
  {
    question: "Where does the evidence come from?",
    answer:
      "Only from sources your workspace is configured to read. Each finding links back to the original conversation so you can inspect the context and resolution.",
  },
  {
    question: "How do I get access?",
    answer:
      "Sign in with a six-digit email code. The pilot is invite-only, so if you do not have access yet, the notes are the best place to follow along.",
  },
];

function FeatureIcon({ paths }: { paths: string[] }) {
  return (
    <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-orange-400/20 bg-orange-400/10 text-orange-300">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className="h-5 w-5"
      >
        {paths.map((d) => (
          <path
            key={d}
            d={d}
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
      </svg>
    </span>
  );
}

export default function Home() {
  return (
    <div className="min-h-screen overflow-x-hidden bg-[#08090b] text-neutral-100">
      <SiteHeader />
      <main>
        <section className="relative isolate overflow-hidden border-b border-white/10">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_top_left,rgba(251,146,60,0.16),transparent_52%)]"
          />
          <div
            aria-hidden="true"
            className="dark-grid pointer-events-none absolute inset-0 -z-10 opacity-70 [mask-image:linear-gradient(to_bottom,black,transparent_88%)]"
          />
          <div className="mx-auto grid max-w-6xl gap-14 px-5 pb-20 pt-16 sm:px-8 lg:grid-cols-[0.95fr_1.05fr] lg:items-center lg:pb-28 lg:pt-24">
            <div className="flex flex-col items-start gap-6">
              <span className="inline-flex items-center gap-2 rounded-full border border-orange-400/20 bg-orange-400/10 px-3 py-1 text-xs font-medium text-orange-300">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full bg-orange-400"
                />
                Free invite-only pilot
              </span>
              <h1 className="max-w-2xl text-4xl font-semibold leading-[1.05] tracking-[-0.04em] text-white sm:text-6xl">
                Find developer conversations{" "}
                <span className="text-orange-400">worth joining.</span>
              </h1>
              <p className="max-w-xl text-lg leading-8 text-neutral-400">
                Start with what a developer actually asked. Check the original
                evidence before you decide whether to reply.
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <a
                  href="#example"
                  className="rounded-full bg-orange-400 px-5 py-3 text-sm font-semibold text-neutral-950 transition-colors hover:bg-orange-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
                >
                  See an example
                </a>
                <Link
                  href="/sign-in"
                  className="rounded-full border border-white/15 bg-white/5 px-5 py-3 text-sm font-medium text-white transition-colors hover:border-white/25 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
                >
                  Sign in with an email code
                </Link>
              </div>
              <ul className="grid gap-2 pt-2 text-sm text-neutral-400 sm:grid-cols-2">
                {TRUST_POINTS.map((point) => (
                  <li key={point} className="flex items-center gap-2">
                    <svg
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                      className="h-4 w-4 shrink-0 text-orange-400"
                    >
                      <path
                        d="m3.5 8.5 2.75 2.75L12.5 5"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    {point}
                  </li>
                ))}
              </ul>
            </div>
            <ProductPreview />
          </div>
        </section>

        <section
          id="features"
          aria-labelledby="features-title"
          className="scroll-mt-24 border-b border-white/10 py-20 sm:py-24"
        >
          <div className="mx-auto max-w-6xl px-5 sm:px-8">
            <div className="max-w-2xl">
              <p className="text-sm font-semibold uppercase tracking-[0.18em] text-orange-400">
                Built for evidence
              </p>
              <h2
                id="features-title"
                className="mt-3 text-3xl font-semibold tracking-[-0.03em] text-white sm:text-4xl"
              >
                Less noise. More context you can check.
              </h2>
              <p className="mt-4 text-base leading-7 text-neutral-400">
                ContextForDev is a workspace for developer conversations that
                actually matter to what you build — with citations attached and
                a human in the loop.
              </p>
            </div>
            <div className="mt-12 grid gap-4 sm:grid-cols-2">
              {FEATURES.map((feature) => (
                <article
                  key={feature.title}
                  className="rounded-2xl border border-white/10 bg-white/[0.03] p-6 transition-colors hover:border-white/20 hover:bg-white/[0.05]"
                >
                  <FeatureIcon paths={feature.paths} />
                  <h3 className="mt-5 text-lg font-semibold tracking-[-0.01em] text-white">
                    {feature.title}
                  </h3>
                  <p className="mt-2 text-sm leading-6 text-neutral-400">
                    {feature.body}
                  </p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section
          id="how-it-works"
          aria-labelledby="how-title"
          className="scroll-mt-24 border-b border-white/10 py-20 sm:py-24"
        >
          <div className="mx-auto max-w-6xl px-5 sm:px-8">
            <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
              <div className="max-w-2xl">
                <p className="text-sm font-semibold uppercase tracking-[0.18em] text-orange-400">
                  How it works
                </p>
                <h2
                  id="how-title"
                  className="mt-3 text-3xl font-semibold tracking-[-0.03em] text-white sm:text-4xl"
                >
                  From signal to a reply you can stand behind.
                </h2>
              </div>
              <Link
                href="/sign-in"
                className="w-fit rounded-full border border-white/15 bg-white/5 px-4 py-2 text-sm font-medium text-white transition-colors hover:border-white/25 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
              >
                Open your workspace
              </Link>
            </div>
            <ol className="mt-12 grid gap-4 md:grid-cols-3">
              {STEPS.map((step) => (
                <li
                  key={step.number}
                  className="rounded-2xl border border-white/10 bg-[#0c0d10] p-6"
                >
                  <span className="font-mono text-xs text-orange-400">
                    {step.number}
                  </span>
                  <h3 className="mt-4 text-lg font-semibold tracking-[-0.01em] text-white">
                    {step.title}
                  </h3>
                  <p className="mt-2 text-sm leading-6 text-neutral-400">
                    {step.body}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section
          id="example"
          // Fragment target of "See an example" and the nav's "Example" link:
          // focusable so following either moves keyboard and screen-reader
          // focus into the example instead of leaving it on the link.
          tabIndex={-1}
          aria-labelledby="example-title"
          className="scroll-mt-24 border-b border-white/10 py-20 sm:py-24"
        >
          <div className="mx-auto grid max-w-6xl gap-10 px-5 sm:px-8 lg:grid-cols-[0.8fr_1.2fr] lg:items-center">
            <div>
              <p className="text-sm font-semibold uppercase tracking-[0.18em] text-orange-400">
                A worked example
              </p>
              <h2
                id="example-title"
                className="mt-3 text-3xl font-semibold tracking-[-0.03em] text-white sm:text-4xl"
              >
                Not every conversation needs a reply.
              </h2>
              <p className="mt-4 text-base leading-7 text-neutral-400">
                The job is to protect your attention. A closed question with a
                clear answer is evidence to skip, not an opening to fill.
              </p>
            </div>
            <article className="rounded-2xl border border-white/10 bg-white/[0.04] p-6 shadow-2xl shadow-black/30 sm:p-8">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-orange-300">
                Worked example, not a live scan
              </p>
              <h3 className="mt-3 text-2xl font-semibold tracking-[-0.02em] text-white">
                Why does this React effect run twice?
              </h3>
              <p className="mt-4 text-sm leading-7 text-neutral-300">
                A developer reported that an effect ran twice on mount in
                development with Strict Mode enabled. The React issue is closed
                and marked as expected behavior.
              </p>
              <a
                href="https://github.com/facebook/react/issues/24502"
                target="_blank"
                rel="noreferrer"
                className="mt-4 inline-flex text-sm font-medium text-orange-300 underline decoration-orange-300/40 underline-offset-4 transition-colors hover:text-orange-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
              >
                Read the original React issue and its resolution
              </a>
              <div className="mt-6 rounded-xl border border-white/10 bg-[#0c0d10] p-4">
                <p className="text-sm leading-6 text-neutral-300">
                  <strong className="font-semibold text-white">
                    Skip this conversation.
                  </strong>{" "}
                  The question already has a resolution. Another reply would
                  repeat it.
                </p>
              </div>
            </article>
          </div>
        </section>

        <section
          id="faq"
          aria-labelledby="faq-title"
          className="scroll-mt-24 border-b border-white/10 py-20 sm:py-24"
        >
          <div className="mx-auto grid max-w-6xl gap-10 px-5 sm:px-8 lg:grid-cols-[0.8fr_1.2fr]">
            <div>
              <p className="text-sm font-semibold uppercase tracking-[0.18em] text-orange-400">
                Good to know
              </p>
              <h2
                id="faq-title"
                className="mt-3 text-3xl font-semibold tracking-[-0.03em] text-white sm:text-4xl"
              >
                Frequently asked questions
              </h2>
              <p className="mt-4 text-base leading-7 text-neutral-400">
                Straight answers about the pilot, the evidence and what the
                product will never do on your behalf.
              </p>
            </div>
            <div className="divide-y divide-white/10 rounded-2xl border border-white/10 bg-white/[0.03]">
              {FAQS.map((item) => (
                <details key={item.question} className="group px-6 py-5">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-base font-medium text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b] [&::-webkit-details-marker]:hidden">
                    {item.question}
                    <span
                      aria-hidden="true"
                      className="text-xl font-light text-neutral-500 transition-transform duration-200 group-open:rotate-45"
                    >
                      +
                    </span>
                  </summary>
                  <p className="mt-3 max-w-2xl text-sm leading-7 text-neutral-400">
                    {item.answer}
                  </p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="relative overflow-hidden py-20 sm:py-24">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(251,146,60,0.12),transparent_62%)]"
          />
          <div className="relative mx-auto flex max-w-3xl flex-col items-center px-5 text-center sm:px-8">
            <h2 className="text-3xl font-semibold tracking-[-0.03em] text-white sm:text-4xl">
              Start with the evidence.
            </h2>
            <p className="mt-4 max-w-xl text-base leading-7 text-neutral-400">
              Find the conversations worth joining, inspect what was actually
              asked, and decide for yourself.
            </p>
            <div className="mt-8 flex flex-wrap justify-center gap-3">
              <Link
                href="/sign-in"
                className="rounded-full bg-orange-400 px-5 py-3 text-sm font-semibold text-neutral-950 transition-colors hover:bg-orange-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
              >
                Sign in with an email code
              </Link>
              <Link
                href="/blog"
                className="rounded-full border border-white/15 bg-white/5 px-5 py-3 text-sm font-medium text-white transition-colors hover:border-white/25 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
              >
                Read the notes
              </Link>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
