import type { Metadata } from "next";
import { SiteHeader } from "@/components/site-header";

// Same wording as the root metadata: launch claims the candidate demonstrates.
// Per-page canonical + Open Graph follow the /blog pattern; the hosted offer is
// contextfor.dev, so the landing page owns its own link-preview data.
export const metadata: Metadata = {
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    url: "/",
    title: "ContextForDev",
    description:
      "Find developer conversations worth joining. Inspect the original evidence before you decide whether to reply.",
  },
};

export default function Home() {
  return (
    <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
      <div className="mx-auto flex max-w-4xl flex-col gap-10">
        <SiteHeader />
        <section className="flex flex-col items-start gap-4">
          <p className="text-sm font-semibold uppercase tracking-wide text-orange-700">For dev tool builders</p>
          <h1 className="max-w-2xl text-4xl font-semibold leading-tight sm:text-5xl">
            Find developer conversations worth joining.
          </h1>
          <p className="max-w-2xl text-lg leading-8 text-slate-700">
            Start with what a developer actually asked. Check the original evidence before you decide whether to reply.
          </p>
          <a className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-600" href="#example">See an example</a>
        </section>
        <section aria-labelledby="example" className="max-w-2xl space-y-4 rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-sm font-medium text-orange-700">Worked example, not a live scan</p>
          <h2 id="example" tabIndex={-1} className="text-2xl font-semibold">Why does this React effect run twice?</h2>
          <p>A developer reported that an effect ran twice on mount in development with Strict Mode enabled. The React issue is closed and marked as expected behavior.</p>
          <a className="inline-block underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-600" href="https://github.com/facebook/react/issues/24502">Read the original React issue and its resolution</a>
          <p><strong>Skip this conversation.</strong> The question already has a resolution. Another reply would repeat it.</p>
        </section>
      </div>
    </main>
  );
}
