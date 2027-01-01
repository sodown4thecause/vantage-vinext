# Proof check: GEO and Google Search Console data

Research date: 30 December 2026. All URLs were fetched that day. "Vendor" means the author sells a related product; such findings are rated medium at most.

Short version: Google's generative-AI data in Search Console has no queries and no positions. ChatGPT almost never cites Reddit. A single "we are cited" check means nothing. On-page GEO recipes have weak support once retrieval is included.

## 1. What AI answers cite

### GEO-01 ChatGPT rarely cites Reddit; Google's AI surfaces cite it far more
- Evidence: Share of answers citing Reddit (AskWatch): AI Overviews 19.0%, AI Mode 12.7%, Gemini 7.1%, Perplexity 1.2%, Copilot 0.8%, ChatGPT 0.1%. Reconn reports AI Overviews 19% and ChatGPT 0.2%.
- Source: https://askwatch.ai/research/studies/reddit-in-ai-search-2026-12 ; https://reconn-ai.com/research/reddit-ai-search
- Source date: 4 Dec 2026; Oct 2026
- Sample/method: 144,473 answers, 160 brands, US, 7 Oct to 2 Dec; 197,314 answers, 1,600+ questions, UK and US, 31 Aug to 25 Oct.
- Conflict of interest: Both are AI-visibility vendors.
- Confidence: medium. Two large samples agree, but both are vendor panels with their own prompt sets.

### GEO-02 Reddit's share of ChatGPT citations collapsed during 2026
- Evidence: Reddit share of ChatGPT citations: May 6.8%, Jun 4.0%, Jul 3.6%, Aug 1.4%, Sep 0.5%, Oct (to 20th) 0.7%. It fell from 3.6% to 0.5% between the weeks of 3 and 10 August. Share of citations in October: AI Overviews 8.5%, AI Mode 4.6%, Gemini 4.3%. YouTube: AI Overviews 5.7%, AI Mode 6.2%, Gemini 0.4%. A second vendor reports Reddit plus Quora share on ChatGPT down 69% from February 2026.
- Source: https://searchengineland.com/tracking-ai-answers-year-unexpected-findings-503814 ; https://lightsite.ai/blog/ai-citation-sources-study-2026
- Source date: 8 Dec 2026; 3 Nov 2026
- Sample/method: 2.3M answers, 14.4M citations, fixed set of 28,943 prompts (ChatTrak); about 207k and 240k cited links (LightSite).
- Conflict of interest: Agency and vendor.
- Confidence: medium. The fixed prompt set makes the trend more credible; absolute shares depend on the prompts.

### GEO-03 Cited Reddit threads are often old and often question or recommendation threads
- Evidence: 68% of cited threads were over a year old and 9% under three months; 57% of Reddit citations went to 10% of cited threads (Reconn). 40.5% of Reddit citations went to "recommendation" titled threads, 10.9% to comparisons; 52.5% of cited threads were cited only once; r/SaaS was the most cited subreddit (524 citations, 38 brands) (AskWatch).
- Source: same two URLs as GEO-01.
- Source date: Oct 2026; 4 Dec 2026
- Sample/method: as GEO-01.
- Conflict of interest: Vendors.
- Confidence: medium-low. Age concentration and the long tail of one-off citations point in different directions for a new comment or thread.

### GEO-04 No study shows that commenting in a Reddit thread causes a citation
- Evidence: The studies found count which threads get cited. None intervenes by posting. Google's guide warns against seeking inauthentic "mentions" in forums and elsewhere.
- Source: https://developers.google.com/search/docs/fundamentals/ai-optimization-guide
- Source date: undated, fetched 30 Dec 2026
- Sample/method: Official guidance, plus absence in my searches.
- Conflict of interest: Google runs the search product described.
- Confidence: low for any claim about effect. Plausible route on Google surfaces only, and untested.

### GEO-05 Own sites and product pages make up most citations; third parties matter for developer tools
- Evidence: Company websites were 73% to 86% of citations on ChatGPT, Gemini and Google's AI surfaces and 87% on Perplexity (Promptly Found). For developer tools, third-party sites were 60.73% and brand sites 39.27%; github.com appeared in 14.41% of developer-tool answers (Parse).
- Source: https://promptlyfound.com/research/what-ai-answers-cite ; https://parse.gl/blog/ai-visibility-for-developer-tools
- Source date: Oct to Nov 2026 data; Nov 2026
- Sample/method: about 26,000 answers, 149,579 citations, UK and US; 155,937 developer-tool citations.
- Conflict of interest: Vendors.
- Confidence: low to medium. The two definitions of "company" or "third-party" differ, so the shares are not comparable.

### GEO-06 For GitHub, repo front pages and Markdown docs are what get cited
- Evidence: 88.55% of GitHub citations were repo roots (59.11%) or Markdown docs (29.44%). In tech documentation queries, ChatGPT cited docs in 19.19% of citation rows against 8.07% for blogs. Having GitHub plus an own site went with winning the top brand slot (22.23% vs 16.53%), which is correlation only.
- Source: https://parse.gl/research/github-repos-and-docs-architecture-in-ai-search
- Source date: 20 Nov 2026
- Sample/method: 5,166,830 citation rows (ChatGPT and AI Mode 1 Sep to 19 Nov; Perplexity Nov), 41,065 github.com citations.
- Conflict of interest: Vendor.
- Confidence: medium.

Hacker News: I found no solid figure for its share of AI citations.

## 2. On-page changes

### GEO-07 The KDD 2024 GEO gains are real in its setup but narrow
- Evidence: Adding quotations, statistics or citations raised position-adjusted word count by 30% to 40% and subjective impression by 15% to 30%. Baseline 19.3; quotations 27.2, statistics 25.2, citing sources 24.6, keyword stuffing 17.7. On Perplexity (200 queries) quotations gave +22%, keyword stuffing -10%. Citing sources gave +115.1% at rank 5 and -30.3% at rank 1.
- Source: https://arxiv.org/abs/2311.09735
- Source date: Nov 2023, updated Jul 2024
- Sample/method: 10,000-query benchmark, GPT-3.5 engine, 5 seeds.
- Conflict of interest: none noted.
- Confidence: medium. The page is already in the model's context, so retrieval is not tested, and the metric is share of words, not being cited.

### GEO-08 Later benchmarks mostly do not reproduce the gains
- Evidence: C-SEO Bench found significant gains in only 3 of 54 cases; the statistics method lowered ranking in 19 of 24 settings; moving a document to the top of the context mattered far more; gains shrink as others adopt the same tactic. SAGEO Arena, with retrieval and reranking included, found body-only rewrites hurt retrieval (one method: retrieval rank -22.35), while title, meta, headings and schema gave +22% hit rate.
- Source: https://arxiv.org/abs/2506.11097 ; https://arxiv.org/abs/2602.12187
- Source date: updated Oct 2025; 2026
- Sample/method: C-SEO Bench: GPT-4o-mini, Claude 3.5 Haiku, o3, o4-mini. SAGEO: full simulated search pipeline.
- Conflict of interest: none noted.
- Confidence: medium-high. Peer-reviewed or preprint benchmarks, not live engines.

### GEO-09 Retrieval matters much more than page features
- Evidence: Every page ChatGPT cited had been retrieved by its search. Retrieval explained 32% of variation (CI 24 to 42), page features 2.8%. Rank 1 was cited 43.8% of the time, ranks 6 to 10 12.2%, ranks 11 to 20 3.5%. Within one website, a better matching paragraph gave +15.5% citations per standard deviation and a better title +14.1%; FAQ, schema, author and summary effects were not significant within a site, though several looked positive across sites. At equal rank, Reddit threads were cited 0.30 times as often, comparisons 0.34, lists 0.54, brand pages 1.71.
- Source: https://arxiv.org/abs/2610.15033
- Source date: 10 Oct 2026
- Sample/method: 158,099 answers, 468,037 citations, 90 days, two US commercial markets.
- Conflict of interest: a monitoring company helped with data.
- Confidence: medium. Large, but observational and via API.

### GEO-10 A 2026 survey rejects "GEO raises visibility 40%" as a general claim
- Evidence: Low confidence that white-hat GEO durably improves organic discovery; very low that citation scores predict clicks or revenue. It recommends 3 to 5 paraphrases, 7 to 8 repeats as a starting point, a placebo or control, and reported intervals.
- Source: https://arxiv.org/abs/2607.14035
- Source date: 15 Jul 2026
- Sample/method: critical review of 45 studies, single author.
- Conflict of interest: none noted.
- Confidence: medium.

## 3. Run-to-run variation

### GEO-11 One check is noise; more questions beat more repeats
- Evidence: Brand identity explained 51.4% of variance, brand by question 29.6%, day 3.0%. For a brand named in 20% to 40% of answers, 20 questions asked once need an 18.1-point move on the same list (30.6 on a new list) to be significant at 95%. 50 questions need 13.6 (20.8 new). 20 questions asked three times still need 13.9. A model change breaks the trend.
- Source: https://arxiv.org/abs/2612.20318
- Source date: 13 Dec 2026
- Sample/method: preregistered; 2,016 answers, 96 buyer questions, 12 categories, Claude only, 3 days.
- Conflict of interest: authors work with Ranqo, a vendor.
- Confidence: medium. Careful design, but one engine and three days.

### GEO-12 Citation share needs roughly 40 to 150+ queries per engine, and engines differ
- Evidence: For a 95% interval 5 points wide on citation share: Gemini about 40 to 50 queries, Perplexity about 100, SearchGPT at least 150. Differences under 5 to 7 points are usually noise. Fix the sample in advance.
- Source: https://arxiv.org/abs/2603.08924
- Source date: v2 9 Jun 2026
- Sample/method: repeated sampling on Perplexity, SearchGPT and Gemini, consumer topics.
- Conflict of interest: vendor (IQRush).
- Confidence: medium.

### GEO-13 Answers and cited pages change constantly
- Evidence: The first-named item differed 32% of the time across repeats; 8 runs found a close leader about half the time, 25 runs 60% (60,000 responses, ChatGPT, Gemini, Perplexity, 200 prompts, 50 repeats, one week in July). Same-day ChatGPT runs shared 15% of cited pages; after 10 weeks the repeatable share fell to 14% on ChatGPT, 29% on Gemini, 0% on Perplexity. Another study found cross-engine URL overlap (Jaccard) of 0.0079.
- Source: https://arxiv.org/abs/2611.30819 ; https://arxiv.org/abs/2610.15033 ; https://arxiv.org/abs/2609.22655
- Source date: 23 Nov 2026; 10 Oct 2026; Sep 2026
- Sample/method: as above; the third used 15 prompts.
- Conflict of interest: none noted for the first.
- Confidence: high that variation is large; the exact figures depend on engine and market.

## 4. Search Console and OAuth

### GSC-01 The generative-AI report gives clicks, impressions and CTR, with no queries or positions
- Evidence: Covers AI Overviews and AI Mode combined; excludes Search Labs and the Gemini app. Dimensions: pages, countries, dates (Pacific time), devices. Search types: web text and multimodal. 1,000-row UI limit, export button, data marked preliminary. Available to all properties since 31 Aug 2026, unless too few impressions or the property is excluded. On 1 Dec 2026 clicks and CTR were added, plus an Insights card showing query groups and impression share in five bands, only for groups with over 100 impressions, rolling out to a subset.
- Source: https://support.google.com/webmasters/answer/16984139 ; https://developers.google.com/search/blog/2026/12/search-generative-ai-insights
- Source date: undated, fetched 30 Dec 2026; 1 Dec 2026
- Sample/method: official docs.
- Conflict of interest: Google.
- Confidence: high.

### GSC-02 Since 9 Dec 2026 the Search Analytics API exposes it through `scope=generativeAi`
- Evidence: Optional `scope` parameter: `overall` (default) or `generativeAi`. Returns clicks, impressions, CTR for web, webMultimodal and Discover. History starts 18 May 2026. No average position, no query breakdown. Properties with no generative-AI impressions return no rows. `rowLimit` 1 to 25,000 (default 1,000), paged with `startRow`.
- Source: https://developers.google.com/search/blog/2026/12/search-console-api-ai-platforms ; https://developers.google.com/webmaster-tools/v1/searchanalytics/query
- Source date: 9 Dec 2026; fetched 30 Dec 2026
- Sample/method: official docs.
- Conflict of interest: Google.
- Confidence: high.

### GSC-03 General API limits: 16 months, 2 to 3 day lag, partial query data
- Evidence: Data usually arrives after 2 to 3 days. At most 50,000 rows per day per search type, sorted by clicks; grouping by page and query can drop data. Anonymised queries are omitted from tables but included in totals. History is 16 months. Quotas: 1,200 queries per minute per site and per user; 40,000 per minute and 30,000,000 per day per project; separate load quotas.
- Source: https://developers.google.com/webmaster-tools/v1/how-tos/all-your-data ; https://developers.google.com/webmaster-tools/limits ; https://support.google.com/webmasters/answer/17011259 ; https://support.google.com/analytics/answer/13682862
- Source date: undated, fetched 30 Dec 2026
- Sample/method: official docs.
- Conflict of interest: Google.
- Confidence: high.

### GSC-04 Testing mode: 100 test users, and Search Console tokens expire after 7 days
- Evidence: Testing status allows up to 100 test users; authorisations and refresh tokens expire 7 days after consent for anything beyond name, email and profile. In production, unapproved sensitive or restricted scopes are capped at 100 new users for the project's lifetime.
- Source: https://support.google.com/cloud/answer/15549945 ; https://support.google.com/cloud/answer/7454865
- Source date: undated, fetched 30 Dec 2026
- Sample/method: official docs.
- Conflict of interest: none material.
- Confidence: high.

### GSC-05 `webmasters.readonly` may be non-sensitive; check the console before planning
- Evidence: Google's public scope list gives no sensitivity label. One developer reports the Cloud console showing `webmasters.readonly` as non-sensitive (and `analytics.readonly` as sensitive) while submitting on 2 Dec 2026. Another checklist says public docs leave it unknown and to assume sensitive. If it is non-sensitive, brand verification (typically 2 to 3 business days) would be the main step; if sensitive, verification "can take up to 10 days" and needs a justification and demo video. Verification also needs a public home page, privacy policy and verified domain.
- Source: https://developers.google.com/identity/protocols/oauth2/scopes ; https://brokenseo.net/blog/google-oauth-verification-sensitive-scopes ; https://github.com/omnipresence-os/gsc-bing-mcp/blob/main/GOOGLE-VERIFICATION.md ; https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- Source date: undated; 2 Dec 2026; 17 Dec 2026; undated
- Sample/method: official docs plus one first-hand account.
- Conflict of interest: the first-hand author links to a product.
- Confidence: medium for non-sensitive (one account, not Google documentation); high for the timelines as stated by Google.

## 5. Does GSC data lead to better decisions?

### GSC-06 Small sites get little query data
- Evidence: On sites with 1 to 99 clicks in 28 days (245 sites), the median share of clicks with no reported query was 78.8%, and 33% had no query clicks at all. Medians: 100 to 999 clicks 59.8%, 1k to 10k 51.3%, over 10k 36.3%. A second sample found a median 43% of clicks and 39% of impressions hidden (87 sites); Ahrefs found 46.77% of clicks anonymised. One new domain had 160 impressions, 4 clicks (all brand) and 27 queries in its first two weeks.
- Source: https://gscdump.com/learn-google-search-console/research/gsc-data-loss-study ; https://gscwizard.com/learn/research/anonymized-queries-in-search-console.html ; https://ahrefs.com/blog/gsc-anonymized-queries ; https://hzsignal.com/blog/new-domain-first-weeks-search-console
- Source date: 10 Dec 2026; 25 Nov 2026; 11 Feb 2026; 3 Jul 2026
- Sample/method: 417 sites; 87 sites; 887,534 properties (April 2025 data); 1 site.
- Conflict of interest: tool vendors for the first and third.
- Confidence: medium. Direction agrees across samples.

### GSC-07 Refreshing content helps in matched data, but nothing shows GSC-driven picks beat guessing
- Evidence: Refreshed pages gained 28% Google pageviews against 9% for matched controls (19-point lift); a simple before-and-after view showed only +4.5%. Changes over 10% of words did better (11% vs 2%). This does not compare ways of choosing pages. A vendor review found only one true controlled split test among the refresh results it examined (+11% on one site).
- Source: https://raptive.com/blog/refresh-analysis-and-google-traffic-growth ; https://rctrl.com/blog/content-refresh-results-controlled-tests
- Source date: updated 26 Jun 2026; 17 Nov 2026
- Sample/method: 103,000 refreshed pages over 16 months, 5,500 matched pairs, mostly food publishers; literature review.
- Conflict of interest: ad network; vendor.
- Confidence: medium that refreshing helps large publishers; low for developer sites. No evidence on "striking distance" or decay rules.

### GSC-08 Formal SEO A/B tests are out of reach for small sites
- Evidence: SearchPilot says split testing needs hundreds of pages on one template and about 30,000 organic sessions a month to the tested group.
- Source: https://searchpilot.com/resources/blog/what-is-seo-split-testing
- Source date: undated, fetched 30 Dec 2026
- Sample/method: vendor guidance.
- Conflict of interest: sells SEO testing.
- Confidence: medium.

## 6. AI referral traffic

### REF-01 AI referrals are small; conversion results disagree
- Evidence: ChatGPT sessions were 0.62% of Google organic (all LLMs 0.73%); 55 sites with conversions showed 13.8% for ChatGPT vs 3.02% for Google organic (Haynes). Peer-reviewed ecommerce work found organic LLM under 0.2% of visits and organic search converting about 13% more (Kaiser and Schulze). An agency study found AI at 2.6% of organic sessions, converting 7.18% vs 6.08%, but 0.62 times for B2B products.
- Source: https://searchengineland.com/chatgpt-sends-less-than-googles-traffic-497705 ; https://ecommerceresearch.org/organic-llm ; https://zenodo.org/records/23040388
- Source date: 21 Oct 2026; data Aug 2024 to Jul 2025; 29 Sep 2026
- Sample/method: 100 sites, over 145M sessions; 973 ecommerce sites; 95 sites.
- Conflict of interest: consultant; academic; agency.
- Confidence: medium for "small share"; low for any conversion advantage.

### REF-02 Documentation sites see more AI traffic, still a small slice
- Evidence: AI referrals rose from 0.75 to about 1.5 per 100 search visits; AI agents were 20.5% of help-centre pageviews in October 2026; ChatGPT was 73% of traceable AI referrals.
- Source: https://helpdocs.io/research/state-of-knowledge-base-traffic
- Source date: 2 Nov 2026
- Sample/method: the vendor's hosted help centres.
- Conflict of interest: help-desk vendor.
- Confidence: low to medium. Help centres, not developer marketing sites.

## 7. llms.txt

### LLM-01 llms.txt has no shown effect on AI citations, and Google Search does not use it
- Evidence: Google: "You don't need to create new machine readable files, AI text files, markup, or Markdown to appear in Google Search (including its generative AI capabilities), as Google Search itself doesn't use them." SE Ranking found no effect on citation frequency. Ahrefs found 97% of llms.txt files got no requests; some requests came from coding agents such as Claude Code.
- Source: https://developers.google.com/search/docs/fundamentals/ai-optimization-guide ; https://seranking.com/blog/llms-txt ; https://ahrefs.com/blog/llmstxt-study
- Source date: undated; shown as 15 Oct 2026; 15 Jun 2026
- Sample/method: official statement; about 300,000 domains; 137,210 domains.
- Conflict of interest: SEO vendors for the two studies.
- Confidence: high for Google Search; medium for other engines. It may still help coding agents read docs, which is not the same as citation.

## Numbers usable for decision rules

From sources:
- "Are we cited" check: at least **50 distinct buyer questions per engine**, asked once per wave, same fixed list before and after. Brand-mention change below about **14 points** is noise (for brands in the 20% to 40% band; GEO-11, Claude only).
- With only 20 questions the threshold is about 18 points. A new question list raises it to about 21 (50 questions) or 31 (20 questions).
- Brands named in under 20% of answers: minimum detectable change about 6 points in that study. Comparing two brands needs about 23.5 points.
- Citation-share interval of 5 points: about 40 to 50 queries (Gemini), 100 (Perplexity), 150+ (SearchGPT) (GEO-12).
- Treat a model change as a new baseline. Report each engine separately.
- GSC lag 2 to 3 days; wait at least that long before scoring a period.

My recommendations and calculations (standard formulas, not from the sources above):
- Spread each wave over at least two dates.
- Zero citations in n independent questions gives a 95% upper bound of about 3/n: zero in 50 means "probably under 6%", not "never".
- CTR near 3%: 95% margin is about ±3.3 points at 100 impressions and ±1.1 at 1,000.
- Detecting a CTR doubling from 3% to 6% (95% confidence, 80% power) needs about 750 impressions per period. Do not judge a title change below that. This ignores position and seasonality, so it is a floor.
- Below about 100 clicks in 28 days, do not rank opportunities by query; use page-level data and say the data is thin (based on GSC-06).

## What contradicts the plan

1. **Joining Reddit threads is not a route to ChatGPT citations.** Reddit appears in about 0.1% to 0.2% of ChatGPT answers. Any benefit is mainly in Google's AI surfaces, and even there causation is untested (GEO-01 to GEO-04).
2. **Hacker News has no measured citation value** in what I found.
3. **On-page GEO recipes are weakly supported.** Generic rewrites can hurt retrieval. Ordinary search ranking and title match matter more (GEO-08, GEO-09).
4. **GSC cannot say which queries trigger AI answers.** No queries or positions in the generative-AI data (GSC-01, GSC-02).
5. **The target users' sites are likely too small** for query-level GSC rules (GSC-06).
6. **A small citation tracker will mostly report noise** unless it asks dozens of questions per engine (GEO-11 to GEO-13).
7. **AI referrals are too small to prove value quickly** on a new site (REF-01).

## What we could not verify

- That posting in a community thread leads to citation.
- Hacker News's share of AI citations.
- Google's own classification of `webmasters.readonly` (see GSC-05).
- Any controlled comparison of GSC-driven content choices against guessing.
- Any controlled test of striking-distance or content-decay rules.
- An official minimum impression count for meaningful GSC rules.
- AI referral share or conversion for developer-tool sites.
- Sample-size figures for ChatGPT's consumer interface; studies use particular engines, APIs or vendor panels.
- Most arXiv items above are preprints; I read abstracts or passages, not every full paper.

Credits used: about 86 metered on searches and scrapes; paper-tool calls did not report a cost (estimated total under 150, cap 1,000).
