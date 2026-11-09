import Link from "next/link";

const LANES = [
  {
    name: "GTM",
    body: "Hourly collectors scan X, Reddit and the dev forums, score every new conversation on five signals, and hand you a morning digest with grounded draft replies.",
  },
  {
    name: "SEO",
    body: "Keywords, SERPs, backlinks and referring domains from real provider data — and a clear answer, not a dashboard you have to interpret.",
  },
  {
    name: "GEO",
    body: "Does the answer engines' world cite you, and for which queries? AI-visibility graphs across ChatGPT, Perplexity and Google AI Overviews.",
  },
  {
    name: "Content",
    body: "Turns what GTM and SEO/GEO find into posts and social copy, grounded in your knowledge base and humanized before it leaves.",
  },
];

const LINK_BUTTON =
  "rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-600 focus-visible:ring-offset-2";

export default function Home() {
  return (
    <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
      <div className="mx-auto flex max-w-4xl flex-col gap-10">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm font-semibold uppercase tracking-wide text-orange-600">
            Vantage
          </span>
          <nav aria-label="Primary" className="flex gap-4 text-sm font-medium">
            <Link className="hover:underline" href="/blog">
              Notes
            </Link>
            <Link className="hover:underline" href="/sign-in">
              Sign in
            </Link>
          </nav>
        </header>

        <section className="flex flex-col gap-4">
          <p className="text-sm font-semibold uppercase tracking-wide text-orange-600">
            GTM workspace for dev tools
          </p>
          <h1 className="max-w-2xl text-4xl font-semibold leading-tight sm:text-5xl">
            Find the developers already asking for what you built.
          </h1>
          <p className="max-w-2xl text-lg leading-8 text-slate-700">
            Vantage reads X, Reddit, Hacker News, Stack Overflow and GitHub issues, then ranks
            every conversation on five signals — <strong>fit, intent, evidence, momentum,
            timing</strong> — with a draft reply that cites your own docs.
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
            <Link
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-600 focus-visible:ring-offset-2"
              href="/sign-in"
            >
              Sign in
            </Link>
            <Link className={LINK_BUTTON} href="/blog">
              Read the notes
            </Link>
          </div>
        </section>

        <section aria-labelledby="lanes">
          <h2 className="text-xl font-semibold" id="lanes">
            Four lanes, one workspace
          </h2>
          <ul className="mt-4 grid gap-4 sm:grid-cols-2">
            {LANES.map((lane) => (
              <li className="rounded-lg border border-slate-200 bg-white p-5" key={lane.name}>
                <h3 className="font-semibold text-slate-950">{lane.name}</h3>
                <p className="mt-2 text-sm leading-6 text-slate-600">{lane.body}</p>
              </li>
            ))}
          </ul>
        </section>

        <p className="rounded-lg border border-slate-200 bg-white p-5 text-slate-700">
          Agents draft; you adapt and post in your own voice. Vantage never posts for you.
        </p>
      </div>
    </main>
  );
}
