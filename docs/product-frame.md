# Product frame (context doc, 7 Nov)

Vantage: the **GTM workspace for dev tools** — and the content workflow that feeds it.

> Read this before porting any slice. It is the product story that the pages,
> routes and agents in this repo exist to deliver. The OpenNext repo
> (`sodown4thecause/vantage`) has the code; this is the intent.

## Search where developers actually talk

The GTM workspace's first job is search. Vantage reads X, Reddit, and the dev
forums where buying conversations actually happen — Hacker News, Stack
Overflow, GitHub issues, YouTube, Product Hunt, Substack, LinkedIn and your
own feeds. Instead of keyword alerts, it ranks every new conversation on five
signals: **fit, intent, evidence, momentum and timing**. The unit of value is
*a thread a helpful comment can win* — not volume.

Every morning you get a digest of the top ranked conversations worth joining,
each with a grounded draft reply — replies cite your own docs and knowledge
base, not invented claims. Agents draft; you adapt and post in your own voice.
Vantage never posts for you.

## How the lanes connect

The three lanes share one chat workspace and one knowledge base:

- **GTM lane (listening → opportunities).** URL onboarding profiles your
  product, finds competitors and proposes sources; hourly, diligent collectors
  scan within your daily budget and score what's new.
- **SEO / GEO lane.** An agent over DataForSEO and Google Search Console
  covers keywords, SERPs, backlinks and referring domains — and checks whether
  ChatGPT, Perplexity and Google AI Overviews actually cite you (GEO). Paid
  provider calls need your approval before they run.
- **Content lane.** It turns what listening and SEO/GEO found into blog
  posts, X articles and social copy, grounded in your knowledge base and run
  through the humanizer plugin before it leaves. You publish; Vantage points
  you to open-source schedulers if you want.

## Bindings between this doc and the slice duties

- The **morning digest** is a durable scheduled job per customer (GTM lane
  agent / notifications agent) — cron in the agent's schedule, not a page.
- The **five ranking signals** are part of state, not ephemeral prompt text:
  store fit/intent/evidence/momentum/timing per conversation.
- **Grounded draft replies** cite the knowledge base — drafts carry citations;
  no invention. This is a content-quality requirement on the scan agent.
- The SEO/GEO lane's **paid-call approval** flow is the flagship consumer of
  the tiered DataForSEO router (AGENTS.md architecture section).
- The **humanizer plugin** runs on the content lane before anything leaves;
  blog drafts land as MDX pieces for Liam to post (Slice 5).
- **Daily budget** caps collector activity — collectors are budget-aware
  checkable in the parity report.
- Onboarding from a URL (profile, competitors, source proposal) is the
  onboarding agent's product surface.
