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

## How the workspace is organized (four tabs, 7 Nov)

The workspace has **four tabs, each AI-agentic — a console over its owning
agents, leveraging as many features as possible**. All four share one chat
workspace and one knowledge base:

- **GTM tab (listening → opportunities).** URL onboarding profiles your
  product, finds competitors and proposes sources; hourly, diligent collectors
  scan X, Reddit, Hacker News and other dev forums within your daily budget
  and score what's new on five signals (fit, intent, evidence, momentum,
  timing); morning digest with grounded draft replies. Source policy (7 Nov):
  **Firecrawl** searches all dev forums, AI forums and subreddits
  (site-scoped `includeDomains`: HN, Stack Overflow, GitHub, Reddit,
  community.openai.com, Hugging Face forums, Dev Community, LMArena, etc.);
  **X runs without the official API** — Scavio's X API (free tier, structured
  JSON, no X dev account; already proven + metered in the OpenNext repo) is
  the primary provider, Scrape Creators (100 free credits then credit-per-
  request) the fallback, per-post providers (twitterapi.io / socialdata.tools
  class) only for bulk jobs. Frequency comes free via incremental
  since-last-post polling over a small query basket, not via bigger polls.
- **SEO tab.** Uses DataForSEO (keywords, SERPs, backlinks, referring
  domains) and Google Search Console. Answers the user's SEO questions from
  real data — paid provider calls need approval before they run.
- **GEO tab.** Also uses DataForSEO, but its AI-visibility/scraper endpoints
  (ChatGPT, Perplexity, Google AI Overviews) — a separate tab and separate
  owning agents from SEO, since the questions and evidence differ: does the
  answer engines' world actually cite you, and for what queries.
- **Content tab.** Turns what GTM and SEO/GEO found into blog posts, X
  articles and social copy, grounded in your knowledge base and run through
  the **blader/humanizer** plugin before it leaves: meaning-preserving rewrite
  that removes generic AI patterns so the writing sounds natural — for blog
  posts especially (it also humanizes wiki pages). The main repo's standing
  decision applies: borrow the rubric, fold it into the existing draft call,
  and never optimize for AI-detector evasion. You publish; Vantage points you
  to open-source schedulers if you want.

## Agent-friendly by construction (Liam, 7 Nov)

An agent (e.g. Claude Code) must be able to use Vantage the way a human does —
including **signing up**: no forms, no CAPTCHA-circus, no hand-copying API
keys. Concretely:

- **Host `auth.md`** (WorkOS open protocol, github.com/workos/auth.md) at the
  service domain: a Markdown manifest with machine-readable OAuth discovery so
  an agent in a terminal can discover registration, verify identity, and
  exchange assertions for scoped access on the user's behalf. Agent-verified
  signups are metered from day one.
- **Skills.** Publish installable skills (the `npx skills add <ref>` pattern)
  that teach outside coding agents how to drive each lane.
- **MCP.** Expose the workspace over MCP/WebMCP (already in the channel map)
  so the same agents Liam runs locally can reach the same feature agents.
- **CLI, eventually.** A thin CLI over the same surfaces when the above are
  proven.

Working principle: **every human action in the UI has an agent-reachable
equivalent.** If a tab can do it, a chat message, webhook, MCP tool, or skill
invocation can do it too. Signup itself is the first thing an agent should be
able to do end-to-end — that's what auth.md is for. Constraint: registration
and OAuth wiring touch Neon Auth settings, so the flows land through Liam's
rule-2 checkpoint before anything is turned on outside preview.

## Client zero (Liam, 7 Nov)

**contextfor.dev is client 0.** We dogfood the product on ourselves: our own
GTM lane runs live scans to find *Vantage's* first users, under the same
budget and approval rules as any customer. Nothing about this is a special
case — it is the workspace doing its job for account 1.

Two standing duties off the back of it:

- **First campaign → first story.** We use the site to find users, then write
  the **client-zero blog post** — how Vantage found its own users — through
  the content tab's normal pipeline: draft agent, knowledge-base grounding,
  blader/humanizer, MDX draft for Liam to post. This story is the first
  end-to-end exercise of the whole pipeline and a required deliverable of
  Slice 5 (see issue #5).
- **Jargon-safe conversations.** Users may not know what GTM, SEO or GEO mean.
  Above the AI input in the workspace chat there are always **three AI-generated
  suggestions** to start a conversation — phrased in plain outcomes ("find
  developers asking for tools like mine", "see which keywords my site is
  losing", "check if ChatGPT ever recommends me"), never bare acronyms.
  Suggestions are generated per user from their own profile state — a small
  agent task owned by the workspace's onboarding/chat agent, refreshable, and
  human-equivalent rules apply (agent-reachable via the channel parity rule).

## Bindings between this doc and the slice duties

- The **morning digest** is a durable scheduled job per customer (GTM lane
  agent / notifications agent) — cron in the agent's schedule, not a page.
- The **five ranking signals** are part of state, not ephemeral prompt text:
  store fit/intent/evidence/momentum/timing per conversation.
- **Grounded draft replies** cite the knowledge base — drafts carry citations;
  no invention. This is a content-quality requirement on the scan agent.
  **Reply policy (Liam, 7 Nov):** drafts are expert-first, never promotional.
  Each suggested reply should read as the most informative answer on the
  thread — tailored to the actual question, grounded in the KB, so it earns
  its way to the top (upvotes on Reddit/HN, prominence on X). No site
  promotion, no link drops: a link appears **only when someone explicitly
  asks for one**; otherwise the name/connection comes from the answer being
  good. The scorer and digest should rank *draftability* the same way: a
  thread where a genuinely helpful answer can win beats one where a link can
  be inserted.
- The SEO and GEO tabs' **paid-call approval** flow is the flagship consumer
  of the tiered DataForSEO router (AGENTS.md architecture section). SEO and
  GEO are **separate tabs with separate owning agents**, even though both ride
  the same router — different endpoint families, different questions.
- The **blader/humanizer** rubric runs on the content tab before anything
  leaves; blog drafts land as MDX pieces for Liam to post (Slice 5). It edits
  articles and wiki-style content, not community replies.
- **Generative UI (Liam, 7 Nov):** answers in every tab stream as text plus
  **json-render** specs (`vercel-labs/json-render`) rendered progressively and
  constrained to the lane catalog — thread cards, keyword/backlink tables,
  AI-visibility graphs, digest cards, and inline ApprovalCards for the
  durable-approval flow. Same specs drive MCP Apps cards (`@json-render/mcp`)
  and digest emails (`@json-render/react-email`). See AGENTS.md architecture
  section. Port note: the main repo's "text plus visuals" answer format is
  realized here as json-render, not ad-hoc widgets.
- **Daily budget** caps collector activity — collectors are budget-aware
  checkable in the parity report.
- Onboarding from a URL (profile, competitors, source proposal) is the
  onboarding agent's product surface.
