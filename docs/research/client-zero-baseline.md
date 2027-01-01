# Client Zero baseline: what is true today

Checked 30 December 2026. These are our own measurements and repository facts, not market evidence. Totals only: no handles, post text or account details.

### CZ-01 The test is fixed: 4 to 31 January 2027, verdict on 1 February
- Evidence: five pass conditions. At least 20 threads worth answering in 28 days; at least half of the daily top 5 worth answering; at least 1.5 times the result of 15 minutes of manual search or Lurk; at least 10 replies with 3 outcomes; no unsupported claims posted. At most 10 threads a day. Reddit, X and forums are reported separately.
- Source: https://github.com/sodown4thecause/vantage-vinext/issues/92 ; https://github.com/sodown4thecause/vantage-vinext/issues/181
- Confidence: high.

### CZ-02 There are no founder labels to learn from yet
- Evidence: the daily review has produced no answered cards so far. Threshold tuning, the Jev comparison and the promotion gate all need founder labels.
- Source: Liam's review routine, 30 December 2026. The notes are private, so only the total is given here.
- Confidence: high.

### CZ-03 The "say no" machinery already exists
- Evidence: the gate returns a skip with one of four reasons: already answered, no concrete opening, nothing new from this founder, insufficient evidence. The founder's skip button uses the same four, so one tap is also a training label.
- Source: `lib/gate/abstention-gate.ts`, `lib/exemplars/types.ts`
- Confidence: high that the code exists. Its accuracy on real threads is unmeasured (CZ-02).

### CZ-04 Free Reddit search is on topic but mostly late
- Evidence: one free search for a founder question returned 25 posts, 24 about getting users for an app. Only 3 were under 24 hours old. No result included the post body, only the title.
- Source: one live treg call, `treg.reddit.search.posts:free`, 30 December 2026.
- Confidence: low. One query. The lateness matters because of CLG-12 in [proof-community-growth.md](proof-community-growth.md).

### CZ-05 Free X search was close to useless for the same question
- Evidence: 20 posts, of which 12 were only a shortened link and none was a person asking the question.
- Source: one live treg call, `treg.x.search.posts:free`, 30 December 2026.
- Confidence: low. One query. The `ladder-reddit-vs-x` experiment repeats this comparison.

### CZ-06 A single AI answer about getting users cited no founder tool
- Evidence: ChatGPT, asked how solo founders get their first 100 users, cited three pages: an accelerator, a bank and an investor. It recommended finding people in relevant communities, including Reddit.
- Source: one live treg call, `cloro.ai-search.chatgpt.scrape:free`, 30 December 2026.
- Confidence: low. One answer is noise (GEO-11 in [proof-geo-gsc.md](proof-geo-gsc.md)).

### CZ-07 The Search Console connection is not live
- Evidence: the work is on an unmerged branch (`feat/google-search-console`), and live consent has not been checked. Nothing writes Search Console rows on this branch.
- Source: repository branches, 30 December 2026.
- Confidence: high.

### CZ-08 The experiment loop is built but has never run against a real database
- Evidence: migrations 0014 to 0017 and 0019 to 0020 are pending. They apply cleanly to a local Postgres copy, where ten runner slots, ingest, budget guard and the daily report all completed with stand-in models and providers.
- Source: local rehearsal, 30 December 2026. See [automations.md](../automations.md).
- Confidence: high for the rehearsal; nothing is deployed.

### CZ-09 The free Reddit and X search routes can't serve customers
- Evidence: neither route is the platform's official API, and neither comes with the written consent that RULE-03 and RULE-09 in [platform-rules.md](platform-rules.md) require. They are used at low volume for Liam's own test, and Liam decides whether to keep them on.
- Source: the two live treg calls in CZ-04 and CZ-05, 30 December 2026.
- Confidence: high for those two calls. The route can change provider at any time.

### CZ-10 Sorting Reddit search by newest loses the topic
- Evidence: the question in CZ-04, sorted by newest, returned 25 posts, of which at most two were about getting customers for a product. Relevance order was on topic but mostly late. The search experiments therefore use relevance order and different phrases each day.
- Source: one live treg call, `treg.reddit.search.posts:free` with `sort: new`, 30 December 2026.
- Confidence: low. One query.
