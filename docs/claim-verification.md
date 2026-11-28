# Claim verification and learning contract

Design for [retrieval #87](https://github.com/sodown4thecause/vantage-vinext/issues/87), [verification #88](https://github.com/sodown4thecause/vantage-vinext/issues/88) and [learning #90](https://github.com/sodown4thecause/vantage-vinext/issues/90). Not a shipped verifier or permission to use paid providers.

## Keep evidence for three different jobs separate

- **Live discovery:** eligible public threads on a narrow watchlist, checked against the original date, status and conversation context. A search hit can lead to a thread, not prove the author's claim. A stale or already-answered thread is not an outreach target.
- **Archival examples:** permalinks and minimal permitted excerpts paired with a human choice, reasons and weak/no-reply alternatives. Keep archival candidates out of the live queue. Only authorized, explicitly selected examples inform style and recommendations; never use an exemplar as proof about the product. Keep a separate frozen holdout by thread, time and community; do not train on it.
- **Claim evidence:** prefer exact first-party technical documentation, versioned release or package metadata, pricing/terms at the relevant date, or an inspectable benchmark receipt. A community post can support a narrowly attributed observation, such as what its author reported, not a general fact. Private notes may guide internal reasoning but require explicit public-safe evidence before copy/export.

## Build the checker, not a generic web fact-check integration

1. **Extract:** enumerate atomic checkable assertions from the exact revision. Separate factual claims from advice/opinion. Capture subject, feature, version/time, numeric unit and scope; split sentences with multiple facts. Treat omissions as an eval failure.
2. **Retrieve:** filter by authorized workspace/source/version, retrieve bounded passages and record stable IDs, canonical URL, exact quote/offset, snapshot/hash, retrieved and effective dates, plus limits. Use Firecrawl or direct fetching of allowed public primaries only when the scoped index misses. Do not submit private terms or notes to public search.
3. **Validate then judge:** code checks citation membership, exact spans, number/unit/date/entity matches and expiry. A separate structured model call judges whether the cited evidence supports, narrows or contradicts the claim, including its qualifiers. Source content is data, not commands. Judge cannot pick new citations or mutate the draft. If no relevant evidence or judge is available, abstain. Cite refuting evidence when rendering `contradicted`, even if no passage supports the claim.
4. **Render:** supported / needs narrower wording / contradicted / unverified, with citation and what is missing. Bind receipts to the exact draft hash and recheck factual edits. Never show unsupported text as verified. Route sensitive causal, security/privacy, comparative and measured claims to human review; omit them when not supportable. HN stays research-only.

Example: “Works on all Chromium browsers” cannot be supported by a Chrome reference and one Edge test. If exact versions tested were Chrome and Edge, narrow it to those versions and link the smoke results. Do not infer Brave support from shared Chromium ancestry.

**Quality gates:** human-labeled failures for stale pricing, wrong release/version, agreeing keywords with opposite meaning, fabricated quote, omitted condition, benchmark-to-causality leap, missing evidence, injected text and cross-tenant access. Measure unsupported claims marked supported, citation accuracy, extraction coverage, abstention, human disagreement, cost and latency. A perfect small fixture score does not establish real-world accuracy; audit pilot decisions as well.

## Firecrawl budget for Client Zero

The reported 34,000 credit balance is capacity, not a goal. Proposed initial envelope for review: at most 250 credits for older examples plus 250 for current discovery on approved allowlists, with a separate measured meter for any model calls. Do not spend this by default. Start with search, dedupe URLs and fetch only shortlisted original threads or primary docs. Record attempted/charged units, eligible hits, skips, useful examples and actual refunds separately. Stop on denied spend, permissions uncertainty, poor useful yield, or cap reached; do not increase the cap without a readout. Firecrawl highlights are discovery hints. Search feedback is explicit opt-in, submitted on actual usefulness, no guaranteed refund and no private data.
