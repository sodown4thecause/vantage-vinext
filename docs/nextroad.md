# Vantage next road (draft v4, as supplied 30 December 2026)

Recommendation: build and validate a founder-led B2B demand desk, not an AI reply bot and not an all-founder SEO/GEO dashboard.
The product turns public buyer questions into a small weekly set of useful, human-posted expert replies and Google Search Console (GSC)-backed page fixes, each with dated receipts and a 28-day outcome review.
Positioning: Find the questions your buyers are already asking in public, answer them usefully as yourself, and make your pages the best answer in Google and AI search.
Promise: Every week, see the few buyer conversations worth joining and the pages worth fixing — each with the receipts, a reply in your voice that you approve, and what changed in Google after.
This document is a hypothesis-led operating plan. It explicitly distinguishes verified research from assumptions that must be proven in Client Zero and paid pilots.
1. Decision summary

Question	Decision
Who is the launch customer?	Founder/owner at a 1–50 person B2B SaaS, technical/AI developer-tool, consultancy or professional-services firm with a verified GSC property, 3–6+ months of non-brand impressions, 20+ indexable pages, ability to publish weekly, no dedicated SEO specialist, and already active under their own name in a buyer community (especially X and Reddit for ADE, code-review, MCP and skill buyers).
What is the product?	A weekly buyer-question brief: permitted social listening → evidence-backed reply cards in the founder's voice → GSC-backed page cards → human approval → outcome review.
What is the only user-facing integration?	Google Search Console (OAuth + CSV fallback). No GitHub connection.
What powers the backend?	DataForSEO, anyapi (permitted sources only), Firecrawl, official Hacker News/YouTube APIs, a graded RAG corpus, and a classifier → planner → executor → claim verifier → json-render pipeline.
What is explicitly not the product?	AI auto-replies, auto-posting, auto-DMs, mass outreach, unlicensed scraping, "all founders" messaging, cross-engine GEO rank guarantees, generic article writing, GitHub integration.
How does this differ from v2?	v2 assumed a unified SEO/GEO/GTM suite with GitHub PRs and a broad ICP. v4 narrows to one founder, one combined job, human-approved participation, and a deterministic evidence spine.
Why "all founders" is not the launch headline
"All founders" remains a long-term accessibility aspiration, not a launch message. It forces one product to serve incompatible jobs — first indexing, local calls, ecommerce orders, creator audience, B2B pipeline and agency reporting — and triggers the cheapest comparison set. The evidence supports one joint job: the same founder does sales, social participation and content, and buyers validate vendors on social and in communities before search.
Explicit non-goals: no auto-posting/commenting/DMs, no "AI SDR", no engagement pods, no unlicensed Reddit/X/LinkedIn/Meta/TikTok scraping, no source without permission or clear terms, no local/GBP/Maps/reviews, no ecommerce revenue attribution, no creator analytics, no precise "AI rank" claims, no full technical audits, no autonomous publishing, no GitHub integration, no public API/MCP, mobile apps, SSO, white-label portals, lifetime deals or multi-agent architecture at launch.
Landing-page hero requirement: X and Reddit must be named at the top of the landing page, not buried in a feature list. They are where technical founders discover and discuss new ADEs, code reviewers, MCP servers and skills, and they are our primary listening sources alongside Hacker News and the public web. Lead with the buyer question, then the sources. Example:
Find the questions your buyers are asking on X and Reddit. Answer them usefully as yourself — with receipts — and make your pages the best answer in Google and AI search.
Listen to X, Reddit, Hacker News and the public web. Get a weekly shortlist of buyer conversations worth joining and GSC-backed pages worth fixing. You approve every reply; we track what changed after you post.

2. What the evidence changed
- Social listening is real but platform-constrained. Forrester (Jan 2026, 17,000+ buyers) found social media the #2 buyer-information source behind generative-AI search. But automated replies to discovered posts are effectively blocked or high-risk on X, LinkedIn, Reddit and Hacker News in Dec 2026. The viable product is permissioned listening plus human-approved drafts, never auto-reply.
- A useful reply can still be good promotion. X ranking rewards replies and likes provide social proof, but likes are non-monotonic with clicks, attribution is mostly dark, and AI/templated replies are increasingly hidden or removed. Measure qualified conversations and outcomes, not vanity likes.
- Native GSC now includes Google generative-AI reporting. Another AI visibility dashboard is a weak wedge. The opening is a weekly, evidence-backed action queue with outcome tracking.
- The low end is crowded. GSC dashboards cost roughly $10–$59/month; social reply tools $19–$39/month; monitoring suites $159–$249+/month. The defensible gap is a joined workflow for the same founder, not a cheaper dashboard.
- The evidence for the combined product is still indirect. No controlled study proves permissioned listening + founder replies + GSC page actions beats any channel alone. Client Zero must test that claim.
3. Product shape

3.1 The weekly loop
1. Connect or upload GSC. Read-only least-privilege OAuth, property picker, encrypted tokens, deletion path; CSV fallback for pilots. Import 16 months of page/query/date/country/device data.
2. Listen through permitted sources. Primary lanes: X and Reddit (via anyapi where platform terms allow), plus the official Hacker News API and public web via Firecrawl/DataForSEO; add LinkedIn and Perplexity where permitted. Listening is read-only; replies are always human-approved and posted manually. Capture thread URL, date, author context (minimal), question, rules/permission reference and evidence availability.
3. Classify and score. Filter for ICP relevance, buyer intent, expertise fit, promotional risk, answerability with evidence, freshness and duplicates. Return an explicit skip / monitor / reply decision with reasons.
4. Produce reply cards. Each card contains: thread link, why now, evidence bullets with citations, outline in the founder's voice, disclosure line, risk flags and recommended action. The founder edits and posts manually. No write API.
5. Produce page cards. Cluster repeated questions and pair them with GSC page/query rows (including Google AI clicks/impressions where available) into 1–3 specific page/query opportunities, each with dated SERP or AI-answer receipts.
6. Approve and track. Founder marks planned / done / ignored with a reason. Record change date and review GSC at 28 days. Weekly digest shows actions, outcomes, failures and abstentions.
7. Abstain honestly. "Insufficient evidence", "not authorized", "source unavailable" and "no action this week" are first-class outcomes.

3.2 MVP surfaces
- GSC onboarding + baseline + three transparent opportunity rules (striking distance, declining pages, high-impression/low-CTR, only clearly explainable cannibalization).
- Listening sweep with dedupe and evidence capture.
- Classifier + opportunity merge/score.
- Reply brief, approval/reject/request-changes, copy/export, manual mark-posted.
- Page brief with exact GSC rows and evidence receipts.
- Claim verifier and citation cards.
- json-render generative UI for brief/reply/evidence cards with safe fallback.
- 28-day outcome review + weekly email digest.
- Small GEO spot-check: 10 founder-approved buyer topics × 2 engines × 3 samples per month, displayed as "mentioned/cited in x of y sampled answers on [date]" with raw receipts and no precise rank claim.

3.3 Architecture: deterministic evidence spine
User question / schedule
  → deterministic normalizer + query planner
  → embedding retrieval over endpoint cards
  → calibrated small classifier/planner over top-k
  → deterministic plan runner (approved endpoints only)
  → normalized Evidence[] (immutable receipts, versions, URLs, dates)
  → synthesis-only executor model
  → claim verifier (support / narrow / contradict / unverified)
  → json-render spec (Zod catalog + validation + safe fallback)
  → human approval → manual post/publish → outcome tracking
Classifier: hybrid cascade rather than one giant prompt. Use deterministic normalization, endpoint-card retrieval, then a calibrated small model over top-k. Select endpoints across DataForSEO, anyapi and Firecrawl with cost/latency awareness and explicit fallbacks. DataForSEO's MCP is meta-tool based (docs_* + api_request), not ~100 separate MCP tools; AnyAPI exposes its catalog through one MCP server with failover and max_cost_usd; Firecrawl covers web search, scrape, extract and monitoring.
Executor: deterministic plan runner first, then a synthesis-only model over normalized evidence. Emit json-render UI plus claim→evidence citations. Validate the spec; reject/repair invalid output; fall back deterministically. Treat all scraped content as untrusted data.
json-render: verified vercel-labs/json-render (Apache-2.0, @json-render/core 0.24.0, Dec 2026), Zod catalog, catalog.prompt(), catalog.jsonSchema(), catalog.validate(), SpecStream RFC-6902 JSONL streaming, React/Vue/Svelte/Solid/RN renderers. It is pre-1.0; pin the version and keep a fallback renderer.
Models (29 Dec 2026 snapshot, re-benchmark before commit): classifier candidates include Claude Haiku 5.5, DeepSeek V4 Flash, GLM-5.3 Flash, Gemini Decision 2; executor candidates include Gemini 3.7 Flash or Claude Sonnet 5.6, escalating to Opus 5.6 / GPT-5.6 Sol. Treat vendor benchmarks as hypotheses.
3.4 Functions to build
Reuse from neondatabase/examples (commit 5a46ff1a…, 22 Dec 2026):
Reuse	Why
answer-support-questions	RAG + citations + escalation pattern
with-hybrid-search-api	BM25/vector/RRF + metadata filters
scrape-web-page	SSRF-safe extraction
receive-webhooks	HMAC, dedupe, lease, replay
jev-triage	Calibrated classifier pattern
openai-agents / google-adk	Structured output / grounded fact-check
mcp-oauth	OAuth MCP pattern
software-factory / workos-sync	Tick/lease/job patterns
aiinbx	Threaded replies + idempotency
notra / context-dev / lobstr-io	GEO/web/social data references
improve-text / rate-limit-postgres / x402-paid-api	Usage limits and ledger patterns
export-csv / delete-old-data	Retention/export
Gaps we must build:
 1. Workspace/auth/RBAC and tenant isolation (RLS fail-closed).
 2. Encrypted connection vault + GSC OAuth/CSV sync.
 3. Provider adapters (Firecrawl, DataForSEO, AnyAPI permitted sources, HN official API) with caching and request IDs.
 4. Postgres-backed job queue, leases, retries/backoff, idempotency and scheduler tick.
 5. Unified cost_ledger with reservation, budget preflight, per-workspace caps and hard stop.
 6. Immutable evidence store: source version, passage offsets, hash, permissions, retrieval log.
 7. Claim/provenance model: claims, citations, verdicts, entailment labels, abstention.
 8. Social listening monitors + permission/rule register + dedupe.
 9. Classifier/planner with confidence, abstention and endpoint routing.
10. Executor + json-render catalog/registry + validation/fallback.
11. Reply approval state machine: draft → changes → approved → manually posted → outcome.
12. GSC opportunity rules, baselines and 28-day outcome review.
13. RAG ingestion/retrieval/evaluation: hybrid pgvector + tsvector, freshness decay, conflict surfacing.
14. Observability, audit log, kill switch, export/deletion.

Suggested schema (high level): workspaces, users, memberships, connections, gsc_properties, gsc_snapshots, sources, source_versions, passages, claims, claim_citations, opportunities, evidence_items, reply_candidates, approvals, outcomes, monitors, jobs, cost_ledger, audit_log. Enforce RLS and least privilege; store tokens server-side encrypted; never log raw secrets or private social data in analytics.

4. Data stack, routing and costs

Provider	Role in MVP	Guardrail
Google Search Console	Only user-facing integration; first-party queries/pages/clicks/impressions/CTR/position; generativeAi scope where available	Read-only OAuth, least privilege, CSV fallback; note no query-level AI breakdown or average position in generativeAi
DataForSEO	SERP/keyword/AI-answer context, competitor snapshots, live evidence	Prefer /live/ for interactive; cache; per-workspace caps; ~$70 credits = limited runway
anyapi	Core listening source for X and Reddit (plus LinkedIn/HN/Perplexity where permitted)	Pricing is per 1,000 requests ("from" prices); platform authorization/legal compliance is not guaranteed by vendor — review terms, keep listening read-only and never auto-reply/post
Firecrawl	Web search/scrape/monitor/research, page evidence	lane: "instant" where possible; 23k credits origin/expiry unknown; cap per workspace
Official HN / YouTube APIs	Permission-clear listening/trends	Respect terms; no generated HN text; no auto-posting
Cost envelope (derived, not a quote): a lean workload (100 tracked queries/week, 20 AI-Mode prompts/week, 1k keyword metrics, selective social calls and 1k Firecrawl credits) is roughly $2.12/active user/month in third-party data; a heavier $20-tier workload is ~$11.51/user/month. Both exclude app LLM reasoning, hosting, database, email, payment fees, support and OAuth verification. At supplied balances, expect roughly 110 user-months of DataForSEO, 94 of AnyAPI and only 23 of Firecrawl at the lean mix. Every paid call needs a per-workspace dollar/credit cap, cost ledger, request ID and global reserve; block before execution if cap would be exceeded.
Routing principle: classifier selects the smallest endpoint set that answers the question, with explicit fallback. Cache by URL/query/location/date. Prefer GSC first-party data; use DataForSEO/Firecrawl only to add dated receipts and competitive context; use social sources only when permitted.

5. RAG corpus and evidence rules

Start Client Zero with ~25–40 curated sources + 4 datasets, not broad crawling.
- Official docs: Google Search Central, GSC API, Bing Webmaster docs, OpenAI/Perplexity/Anthropic retrieval guidance, llms.txt docs.
- Core papers: GEO (KDD 2024), C-SEO Bench, CC-GSEO-Bench, Search Arena, 2026 measurement/attribution papers, RAG/citation verification papers.
- Large-sample studies: Pew, Semrush, Ahrefs, Seer Interactive, Yext; treat vendor studies as evidence with method/COI notes.
- Datasets: GEO-bench, C-SEO Bench, E-GEO, Search Arena.
- Providers: DataForSEO, Serpstat, SearchAPI, Similarweb, CrUX, web-archive-org via Alexandria where useful.

Evidence grading: A–D rubric (official spec / controlled large study / practitioner case / opinion), source-version metadata (method, sample, COI, rights, expiry, hash), claim/passage spans with offsets and entailment labels.
Retrieval: allowlisted Firecrawl pipeline, immutable versions, near-dup dedupe, structure-aware chunking, pinned embeddings, pgvector + tsvector hybrid RRF, reranking, sufficiency gates, conflict surfacing, class-based freshness decay, RLS-isolated workspace corpus.
Rights: FULL / QUOTE / LINK / PRIVATE tiers with quote caps, attribution and revocation. Do not mix client-private data into the shared corpus. Legal review for quote limits and dataset redistribution before commercial launch.
Evaluation: golden set covering recall@k, citation entailment, false-approval rate, abstention precision and update drift. Every published claim carries an evidence ID.

6. Automations

MVP (build now)
1. GSC sync + baseline — scheduled snapshot, 16-month backfill, data-state labels.
2. GSC decay/anomaly + opportunity rules — weekly three-action queue with exact rows.
3. Content-refresh briefs — page/query opportunity → specific edit brief + receipts.
4. Conversation listening sweep — X + Reddit + HN official API + public web via Firecrawl/DataForSEO (LinkedIn/Perplexity where permitted); dedupe, classify, score, abstain.
5. Evidence-backed reply drafts — claim receipts, founder-voice outline, disclosure, approval state.
6. 28-day outcome review — planned/done/ignored reasons + GSC follow-up.
7. Evidence/source freshness monitor — flag stale sources, revalidate or supersede.
8. Weekly digest — only notify when there is something new; no filler.

Phase 2 (after retention signal)
- Competitor page/SERP monitoring via Firecrawl monitor/changeTracking + DataForSEO.
- Small AI-visibility spot-check (GSC generativeAi + repeated sampled probes).
- Thin source-freshness automation and shareable saved reports.

Later (after gates)
- Broad trend monitoring, deeper GEO probes, GA4/CRM outcome tracking, agency multi-site controls, CMS draft handoff.

Execution plane: keep the existing Cloudflare Worker cron + Queue + Workflow; use Firecrawl monitor webhooks and DataForSEO pingback/postback for event-driven work; on-demand calls for paid evidence/drafting. Do not add Neon Functions as a second scheduler unless the existing plane cannot meet a named test. Every automation needs idempotency, retries/backoff, a kill switch, per-workspace caps and human approval for any external write.

7. Experiments and decision models

Hypotheses to test (H1–H7)
1. The narrow founder has recurring buyer questions and page opportunities.
2. A weekly brief changes decisions/actions versus manual or generic LLM.
3. Evidence-backed replies are preferred by blind reviewers and avoid spam signals.
4. GSC + live evidence produces more specific, defensible recommendations than GSC alone.
5. Founders return weekly and mark actions done.
6. At least 5–10 target firms pay and renew.
7. The combined loop beats a GSC-only wedge and a social-only wedge.

Decision models
- Reply-worthiness score: hard gates (permission, relevance, expertise fit, no auto-post) + weighted score with cutoffs (proposed 65 / 45; recalibrate on first 100 labels).
- Evidence sufficiency: source authority, recency, directness, contradiction, coverage; otherwise abstain.
- Intent/trend scoring: z-score rules with dedupe and freshness decay.
- Priority queue: impact × evidence confidence × timeliness ÷ effort/risk.
- Abstention/coverage rules: "insufficient evidence / not authorized / source unavailable" are valid outcomes.
- Calibration: Brier/ECE on classifier confidence; measure false approvals and false flags separately.

Rubrics
- Reply rubric (6 dimensions): accuracy/citation support, usefulness, specificity, founder voice, disclosure/risk, spam risk. Hard fails for unsupported claims, undisclosed affiliation or rule violations.
- SEO/GEO recommendation rubric (6 dimensions): evidence, specificity, feasibility, expected impact, measurement plan, risk. Hard fail for fabricated metrics or guaranteed rankings.

Measurement
Track minimum events separately: preview_started, gsc_connected_or_exported, brief_viewed, action_accepted, reply_posted_manually, page_marked_done, outcome_reviewed_28d, paid, renewed, refunded, cancelled. Keep raw text, handles, tokens and private URLs out of analytics. Report counts and denominators; do not call likes or opens "customers".
30/60/90-day gates (proposed, calibrate in pilot)
- Days 1–30: 30 interviews; 15 concierge reports; ≥10 data handoffs; ≥5 non-friend payers; ≥5 implement one action within 14 days; ≥3 ask for next report unprompted. Stop if <5 non-friend paid pilots after 30 qualified pitches or <8/30 show repeated workflow.
- Days 31–60: 10 paid pilots; 80% reach first useful action in <15 min; 60% accept at least one action; 50% mark one done in 14 days; 6/10 complete two cycles; 5/10 "very disappointed" if lost. Stop/change if <40% complete an action or <50% of 20 qualified GSC attempts connect/export after one redesign.
- Days 61–90: 6/10 renew month two; 5/10 paid through month three; 40% of accepted actions marked done; 3 referrals; 20 accounts / ~$1k MRR; 60% active at 8 weeks; provider cost <15–20% of revenue. Stop/pivot if <5/10 remain paid through month three; if social reply shows no lift vs holdout, keep GSC-first wedge and make social an evidence layer only; if users only pay for one-time audits, become a productized audit/service.
8. Client Zero run and case study

Scope: the founder's own contextfor.dev workspace — one property, one founder-operator, one independent non-founder reviewer, 4 active weeks + 28-day outcome window, primary listening sources X + Reddit plus official HN API and public web via Firecrawl/DataForSEO (LinkedIn/Perplexity optional where permitted), one GSC property, fixed 10-prompt GEO panel (2 engines × 2 draws per wave).
Caps: ≤12 reply candidates, 6–8 replies posted manually, ≤12 SEO actions generated with 3–5 shipped, cash capped at $30–50 (DataForSEO ≤$20, Firecrawl ≤2,500 credits, LLM ≤$10), founder time ≤6 hours/week, and no new feature built just for the case study.
Mandatory Day-0 dry run: run five threads and one GSC snapshot through the product; classify each step as product / operator-assisted / manual. If a surface cannot run end-to-end, label the case study "concierge-assisted Client Zero" and publish the manual-step count. The 8 Dec 2026 product audit found claim receipts and RAG retrieval in code but no production evidence ingestion, no wired abstention gate, fixture-only watchlists, memory-only approvals and placeholder SEO/GEO workspaces — the dry run is required.
Timeline: setup/pre-registration Days −5 to 0; active run Days 1–28; outcome window and data freeze Days 56–60; writing/publication Days 57–65. Cadence: Monday GSC snapshot + three actions; Monday/Thursday listening sweeps + top-5 reply briefs; daily 10–15 minutes for reply notifications; Friday evidence-pack close + 15-minute reviewer check.
Measurement: pre-register three arms for replies (manual, generic LLM, product) and three sources for SEO/GEO recommendations; blind reviewer scoring; founder separately records which draft they would post and which action they would ship. Use 84-day GSC + 14-day social baselines, matched controls, alternating-week manual vs assisted, blind paired comparisons (30 pairs; 20/30 wins ≈ p 0.049), 25% holdout, codebook/κ protocol and confounder log. Small samples are descriptive, not causal.
Evidence ledger: append-only record of source URLs/archived snapshots, exact GSC rows, thread text, retrieval logs, model/prompt versions, claim→evidence receipts, founder decisions and edit diffs, posted URLs/timestamps, +72h/+7d metrics, 28-day GSC rows, matched-page rows, GEO probe outputs, provider request IDs, costs and stopwatch minutes. Every published number maps to an internal evidence ID audited by the reviewer.
Publication gates:
- Gate A — Client Zero results report: requires public pre-registration, ≥12 reply candidates and ≥6 posted product-assisted replies, ≥3 SEO/GEO actions shipped with ≥28-day post data (or ≥2 with data and rest pending), ≥80% of claims mapped to evidence IDs, reviewer audit signed, redactions done, no unresolved community-rule violation.
- Gate B — Client Zero learning report: no outcome/ROI claims; publishes process metrics, receipts, failures, manual-step count and next tests when volume or 28-day data is insufficient.
- Gate C — delay publication if product failure blocks evidence; do not silently extend the window.

Case study structure (~2,000–3,000 words + appendix): disclosure box (n=1, founder is customer, concierge-assisted where noted) → counts-not-adjectives TL;DR → what it wanted to falsify → method and arms → before/after and arm comparisons → 3–4 worked receipts including one rejection/abstention and one caught failure → product changes/issue links → limitations → redacted reproduction appendix. Supportable claims: activity counts, blinded preference (single-rater limits), self-timed efficiency, cost; GSC associations are observational with matched pages and confounders. "Our product increases traffic/revenue" is not supportable from n=1.
Weak-results playbook: at Day 28 publish Gate B, separate product failure from market noise, fix the top product failure, and run a second pre-registered cycle as a separate dated update — never swap metrics or turn observational deltas into causal claims.

9. Roadmap for nextroad.md

Phase 0 — Foundation and guardrails (Weeks 1–2)
Ship workspace/auth/RBAC, encrypted connection vault, explicit migrations, RLS fail-closed policies, audit log, Postgres-backed job queue, cost_ledger with reservation/budget preflight, GSC OAuth + CSV fallback, 16-month baseline and three transparent opportunity rules.
Deliverable: a workspace can connect or upload GSC and see three opportunities with exact rows/reasons; cross-tenant tests pass; every paid call is metered.
Stop: GSC connect/export below 50% of 20 qualified attempts after one onboarding redesign.
Phase 1 — Listening and evidence (Weeks 2–3)
Add provider adapters (Firecrawl, DataForSEO, AnyAPI permitted sources, HN official API), monitors + scheduler tick, webhook verification/dedupe, normalizer, classifier with confidence/abstention, opportunity merge/score, immutable evidence capture and hybrid retrieval.
Deliverable: scheduled sweep produces deduped items and evidence-linked opportunities; a budget hard stop prevents an over-cap call.
Stop: opportunity volume below 10/week for the design partner → fall back to GSC-only wedge.
Phase 2 — Reply briefs, approval, generative UI (Week 3)
Add deterministic planner, executor, claim verifier, json-render catalog/registry for brief/reply/evidence cards, approval/reject/request-changes, copy/export and manual mark-posted/implemented.
Deliverable: every factual claim is cited or returns "insufficient evidence"; verifier rejects an unsupported claim in test; approval writes audit; spec validates with safe fallback; no social or CMS write API.
Stop: blind reply win rate ≤50% or accuracy fails → keep GSC-first positioning.
Phase 3 — GEO spot-check, outcomes, Client Zero (Week 4)
Add 10-prompt × 2-engine × 3-sample monthly GEO panel with raw receipts, 28-day outcome review, weekly digest, golden-set evaluation, observability, alerts, security/cost/load tests and the Client Zero runbook.
Deliverable: one complete loop on Client Zero data with "mentioned/cited in x of y sampled answers on [date]", data-state labels, cost per approved action, incident/kill-switch drill.
Gate to Phase 4: 30-day gates met — ≥5 non-friend payers, ≥60% accept at least one action, ≥50% mark one done in 14 days, reply quality holds across two blind batches, no policy or disclosure incident.
Phase 4 — Paid pilots, retention, case studies (Days 31–90)
Run 10 paid pilots at $49–79/month, the 25% social holdout, GSC-only vs GSC+evidence blind comparison, matched-page 28-day reads, PMF survey and five case studies. Build competitor monitoring, deeper GEO probes and thin source-freshness automation only after retention signals.
Gate to scaling: 6/10 complete two weekly cycles, ≥40% "very disappointed", 6/10 renew month two, 5/10 paid through month three, provider cost below 15–20% of revenue, a $29 account served for under $6/month.
Stop/pivot: fewer than 5/10 paid through month three → stop scaling and rerun discovery; users only pay for one-time audits → become a productized audit/agency service; social reply shows no lift vs holdout → keep GSC-first wedge and make social an evidence layer only.
Deferred until after gates
Autonomous posting/publishing, GA4/CRM/Shopify/CMS/GitHub connectors, broad X/LinkedIn/Instagram/TikTok monitoring without documented permission, daily all-engine AI rank tracking, public API/MCP, mobile apps, SSO, white-label portals, multi-agent architecture, usage-based enterprise billing.

10. What remains unverified
- No direct customer interviews, paid pilots, churn data or conversion tests for this exact combined product.
- No reliable 2025–2026 survey measures software willingness to pay by founder segment.
- No data shows what share of founder-led B2B firms have both a GSC-verified site and active social participation.
- No controlled study proves permissioned listening + founder replies + GSC page actions beats any channel alone.
- No public benchmark exists for "useful reply rate", evidence-backed reply acceptance or reply-to-qualified-conversation conversion.
- Client Zero property, traffic, content, GSC history and permissioned social source have not been inspected/consented.
- Provider costs, latency and output quality were not tested live; AnyAPI $20 balance conversion, rate limits, uptime and upstream authorization are unmeasured.
- Platform facts need rechecking before publication: X AI-reply approval conflict, YouTube quota changes, LinkedIn/Meta/TikTok API eligibility, and no published classifier thresholds/false-positive rates for AI-text enforcement.
- Hosted product end-to-end capability is known only from the 8 Dec 2026 audit; the Day-0 dry run must settle it.
- Open items: Google OAuth sensitive-scope review timing; Firecrawl credit origin/expiry and monitor failure semantics; DataForSEO exact callable MCP tool list and Section 7.1 enforcement for AI-answer products; embedding/reranker performance on SEO/GEO jargon; json-render token overhead; claim-verification accuracy; legal review of quote limits, consent templates and FTC/EU AI Act disclosure for short replies; whether rubric weights/thresholds survive first-100-label calibration.
11. Immediate next actions
1. Confirm this v4 plan and whether nextroad.md should replace or sit beside nextroadmap.md in the repo.
2. Run the Day-0 dry run on contextfor.dev: five threads + one GSC snapshot through the current product; label product / operator-assisted / manual steps.
3. Pre-register Client Zero (arms, baselines, metrics, gates, caps, publication gate) before posting or shipping anything.
4. Start GSC OAuth verification and prepare CSV fallback.
5. Build Phase 0 only — auth/workspace/RBAC, encrypted vault, cost ledger, job queue, GSC connect/upload + baseline + three opportunity rules.
6. Curate the initial RAG corpus (~25–40 sources + 4 datasets) with rights/expiry metadata.
7. Run 30 interviews across the narrow ICP and record evidence in the ledger; do not broaden to "all founders" unless the gates support it.

Sources and detailed evidence: Evidence reply SaaS architecture report. All thresholds, pricing, platform policies and model prices are 29 December 2026 snapshots and proposals unless marked verified in the report.
