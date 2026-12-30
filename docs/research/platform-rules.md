# Platform rules for Vantage, as of December 2026

Research date: 30 December 2026. **This is not legal advice.** Get a lawyer before selling a product that uses this data.

Product assumed: Vantage reads Reddit and X through a third-party data provider (AnyAPI, with Firecrawl as backup), reads Hacker News, may read a user's Google Search Console, and never posts. Risk ratings are my judgement. "Personal" means one operator testing for themselves; "paid" means selling to others.

Some platform pages are blocked by Firecrawl's policy (several reddit.com, developers.reddit.com, docs.x.com and devcommunity.x.com pages). Where noted "search excerpt", the quote comes from the search result text for that official URL, not a full page read. No other tool was used to get around a block.

## Summary

| Source | Personal test | Paid product | Main reason |
|---|---|---|---|
| Reddit data via third party | Medium | **High** | Approval and written permission required; litigation against scrapers |
| Reddit continuity | Medium | **High** | Public Data API and RSS being closed |
| X data via third party | Medium | **High** | Scraping banned without written consent |
| X official API | Low | Medium | Pay-per-use scope and content duties |
| Posting rules (all three) | Low | Low to Medium | Vantage never posts; users can still break rules |
| Hacker News reading | Low | Low to Medium | Official API, but YC limits commercial use of the site |
| Search Console | Low | Medium | Limited use, consent and deletion duties |

## Reddit

### RULE-01 Approval is required before accessing any Reddit data
- Evidence: "Approval is required: You must request access and get explicit approval before accessing any Reddit data through our services, and you must agree to comply with all applicable Terms." Also "All developers must use the Developer Platform (“Devvit”) to build apps on Reddit." and "Programmatic activity outside of Devvit is strictly limited to explicitly approved use cases."
- Source: https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy
- Source date: page showed "Updated 13 days ago", fetched 30 Dec 2026
- Confidence: high.
- For Vantage: applies even to non-commercial use and names "AI agents". Reading through a provider does not supply approval. Personal: Medium. Paid: High.

### RULE-02 Commercial use needs written permission and a contract
- Evidence: "If you’d like to use Reddit data for commercial purposes, you’ll need Reddit’s explicit written approval first." Help page: commercial purposes include "Services, research, or data access for fees" and "Subscription services", and "we’ll require a contract." Developer Terms forbid, without approval, access "by or on behalf of a business or as part of a service or product that is monetized".
- Source: https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy , https://support.reddithelp.com/hc/en-us/articles/14945211791892-Developer-Platform-Accessing-Reddit-Data , https://redditinc.com/policies/developer-terms
- Source date: fetched 30 Dec 2026; help page "Updated 7 months ago"; Developer Terms last revised 24 March 2026
- Confidence: high.
- For Vantage: a paid product, including a paid pilot, needs this. GummySearch says it could not get such an agreement and shut down its Reddit product (https://gummysearch.com/new-chapter/ , 27 December 2026). Personal: Low. Paid: High.

### RULE-03 Scraping and third-party collection are prohibited without consent
- Evidence: User Agreement: "scraping the Services without Reddit’s prior written consent is prohibited". It bars collecting data, or causing it to be collected, "by any means (automated or otherwise)" except as permitted. Policy: the commercialisation ban "extends to accessing or collecting Reddit data without permission by any means". The provider's own terms put lawfulness on the customer: "You are solely responsible for ensuring that your collection and use of Customer Data is lawful."
- Source: https://redditinc.com/policies/user-agreement , https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy , https://getanyapi.com/terms
- Source date: User Agreement effective 15 December 2026; AnyAPI terms updated 21 November 2026
- Confidence: high on the text; medium on how a court would treat a customer of a provider.
- For Vantage: a vendor in the middle does not remove the risk and does not indemnify it. AnyAPI's terms also require the customer to indemnify AnyAPI. Personal: Medium. Paid: High.

### RULE-04 Public API access is ending; RSS has already been switched off
- Evidence: official registration page: "Starting January 12, 2027, we’ll begin removing API access for apps and users that haven’t registered or engaged with the Reddit Developer Platform Team." r/modnews: "we’ll stop supporting RSS feeds on November 13, 2026". Reporting and several secondary sources give March 2027 as the end of remaining public API access, and 31 October 2026 as the last day for new access requests.
- Source: https://developers.reddit.com/app-registration (search excerpt), https://reddit.com/r/modnews/s/V849QzpM03 (search excerpt), https://dev.to/shantanu_jain/reddit-api-shutdown-2027-key-dates-and-what-to-do-now-25c8
- Source date: announced 30 September 2026
- Confidence: high for 12 January and 13 November; medium for March 2027 and 31 October (secondary).
- For Vantage: there may be no legitimate new self-serve route. Third-party reads could break without notice. Personal: Medium. Paid: High.

### RULE-05 Reddit is suing over scraped data obtained through intermediaries
- Evidence: in Reddit v. SerpApi (S.D.N.Y.), the court on 31 July 2026 largely denied motions to dismiss Reddit's DMCA anti-circumvention claims against SerpApi and its customer Perplexity, including claims about Reddit snippets taken from Google results. On 3 December 2026 the court also largely refused to dismiss Oxylabs. These are pleading-stage rulings, not findings of liability.
- Source: https://loeb.com/en/insights/publications/2026/08/reddit-v-serpapi-llc , https://news.bloomberglaw.com/ip-law/oxylabs-also-fails-to-duck-reddit-ai-scraping-suit-of-perplexity
- Source date: August 2026; 3 December 2026 (search excerpt)
- Confidence: medium-high.
- For Vantage: a customer of a data provider was named as a defendant. Reading Reddit through a search-results route is not a safe fallback. Personal: Low. Paid: High.

### RULE-06 AI training, and some AI reuse, is prohibited without permission
- Evidence: policy bans using data "to train machine learning or AI models, or generate outputs from Reddit data as a substitute to accessing Reddit". Developer Terms bar use "to train large language, artificial intelligence, or other algorithmic models or related services without our permission". Data API Terms require rightsholders' express permission to train a model on user content.
- Source: https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy , https://redditinc.com/policies/developer-terms , https://redditinc.com/policies/data-api-terms
- Source date: as above; Data API Terms last revised 20 July 2026
- Confidence: high on text; low on whether scoring or summarising a thread with a hosted model counts.
- For Vantage: do not train or fine-tune on Reddit text. Keep example stores and summaries under review: saved examples and "read it here instead of on Reddit" summaries are the exposed uses. Use model providers that do not train on inputs. Personal: Medium. Paid: High.

### RULE-07 Deleted content must be deleted
- Evidence: "if any User Content is deleted ... or removed from the Services, you will delete or modify that User Content and, as applicable, related App Content ... as soon as possible". Data must also be deleted when no longer needed, on Reddit's request, and on termination.
- Source: https://redditinc.com/policies/developer-terms
- Source date: last revised 24 March 2026
- Confidence: high.
- For Vantage: store links and minimal text, set a retention limit, re-check before display, and purge derived copies. A provider feed may not tell you about deletions. Personal: Medium. Paid: High.

### RULE-08 No spam or inauthentic promotion, automated or manual
- Evidence: spam is "repeated or unsolicited actions (whether automated or manual) that negatively affect users, communities, and/or Reddit itself". Examples include tools such as "generative AI tools" that facilitate spam. Rules: "Participate authentically in communities where you have a personal interest, and do not spam". Communities add their own rules.
- Source: https://support.reddithelp.com/hc/en-us/articles/360043504051-Spam , https://redditinc.com/policies/reddit-rules
- Source date: spam page "Updated 2 months ago"; rules page undated, fetched 30 Dec 2026
- Confidence: high.
- For Vantage: not posting and having the user write replies is the right design. Show community rules, suggest disclosure, and allow "do not reply". Personal: Low. Paid: Medium (users' conduct reflects on the product).

## X

### RULE-09 Scraping is banned without written consent, with liquidated damages
- Evidence: "crawling or scraping the Services in any form, for any purpose without our prior written consent is expressly prohibited". Damages of "$15,000 USD per 1,000,000 posts" apply above 1,000,000 posts requested, viewed or accessed in 24 hours.
- Source: https://legal.x.com/content/dam/legal-twitter/site-assets/x-terms-of-service-2026-10-09/en/x-terms-of-service-2026-10-09.pdf
- Source date: effective 9 October 2026. X has announced updates effective 1 and 17 January 2027 (https://blog.x.com/en/company/jan-2027-terms-updates , search excerpt); re-read the scraping clause then.
- Confidence: high for the current text.
- For Vantage: if the provider scrapes rather than using X's API under licence, the data path conflicts with these terms. Ask AnyAPI how it gets X data. The damages threshold is far above a test's volume; the ban is not tied to volume. Personal: Medium. Paid: High.

### RULE-10 The official pay-per-use API is for limited scale and carries content duties
- Evidence: "Pay-Per-Use access ... is designed for hobbyists, commercial prototyping, early-stage X product integrations, and supporting applications with limited end-users. If you use the X API and X Content beyond this scope, then you must apply (or already subscribe to) an Enterprise plan". Stored content "must" be kept current and deleted or modified "within 24 hours after receiving a request". Redistribution is restricted to IDs in many cases.
- Source: https://docs.x.com/developer-terms/policy
- Source date: undated, fetched 30 Dec 2026
- Confidence: high.
- For Vantage: the official API suits a personal test. A paid product may need Enterprise. Matching an X handle to an off-X identity needs express opt-in, so keep not storing author handles. Personal: Low. Paid: Medium.

### RULE-11 No model training with X content
- Evidence: developers may not "use the X API or X Content to fine-tune or train a foundation or frontier model". X's developer guidelines list scraping via browser automation as grounds for permanent suspension and prohibit using X data to train ML models (Grok excepted).
- Source: https://docs.x.com/developer-terms/agreement , https://docs.x.com/developer-guidelines (both search excerpts)
- Source date: undated, fetched 30 Dec 2026; a third party gives the Agreement as last updated 27 April 2026
- Confidence: medium.
- For Vantage: no training. Check the guidelines' broader ML wording before building a learned ranker on X content. Personal: Low. Paid: Medium.

### RULE-12 API price: $0.005 per post read
- Evidence: "Posts: Read $0.005 per resource"; "User: Read $0.010 per resource"; post create $0.015, or $0.200 with a URL; "capped at 3 million Post reads per monthly billing cycle"; a spending limit blocks requests when reached.
- Source: https://docs.x.com/x-api/getting-started/pricing (search excerpts, including X's localised pages for create prices)
- Source date: undated, fetched 30 Dec 2026
- Confidence: medium-high.
- For Vantage: a cost issue, not a permission issue. Put the reads behind the spend gate. Personal: Low. Paid: Medium.

### RULE-13 Automated replies are tightly restricted
- Evidence: 23 February 2026: "replies via the API will only be permitted if the replier has been explicitly summoned by the original post’s author" (self-serve tiers). Automation rules: "sending automated replies to posts based on keyword searches alone is not permitted", and "the deployment or operation of any AI reply bot requires prior written and explicit approval".
- Source: https://devcommunity.x.com/t/x-api-v2-update-addressing-llm-generated-spam/257909 (search excerpt), https://help.x.com/en/rules-and-policies/x-automation
- Source date: 23 February 2026; rules "Updated April 2026"
- Confidence: high.
- For Vantage: keep manual posting. Do not add one-click or scheduled replies. Personal: Low. Paid: Low.

## Hacker News

### RULE-14 No generated or AI-edited text, and not mainly for promotion
- Evidence: "Don't post generated text or AI-edited text. HN is for conversation between humans." "Please don't use HN primarily for promotion." Also "Don't solicit upvotes, comments, or submissions."
- Source: https://news.ycombinator.com/newsguidelines.html
- Source date: undated, fetched 30 Dec 2026; secondary reports date the comment rule to 11 March 2026
- Confidence: high.
- For Vantage: give research and primary links only, with no drafts and no rewriting of the user's text. Personal: Low. Paid: Low if enforced in the product.

### RULE-15 The official API is public with no stated rate limit
- Evidence: "we're making the public Hacker News data available in near real time" and "There is currently no rate limit." The read-me also warns that changes may not be backward compatible.
- Source: https://github.com/HackerNews/API
- Source date: undated, fetched 30 Dec 2026
- Confidence: high for the quotes; low on the licence covering commercial reuse of content, which was not established.
- For Vantage: use this API, not page scraping. Personal: Low. Paid: Low to Medium.

### RULE-16 Y Combinator's terms restrict commercial use and scraping of the site
- Evidence: "you agree not to display, distribute ... copy, create derivative works from, modify, sell, resell, exploit, transfer or upload for any commercial purposes, any portion of the Site, use of the Site, or access to the Site", "Unless otherwise expressly authorized herein or in the Site". Site Content may not be scraped. Buying or selling upvotes, comments or accounts is "strictly prohibited".
- Source: https://www.ycombinator.com/legal/
- Source date: terms date not captured, fetched 30 Dec 2026
- Confidence: medium. How this interacts with the public API is unclear.
- For Vantage: link rather than copy. Ask YC before selling a feature built on HN content. Personal: Low. Paid: Medium.

## Google Search Console

### RULE-17 The Search Console API is under the Google APIs Terms
- Evidence: "By using this API, you consent to be bound by the Google APIs Terms of Service". Those terms bar permanent copies of API content, or caching longer than the cache header permits, unless the content owner or law permits it.
- Source: https://developers.google.com/webmaster-tools/v1/terms , https://developers.google.com/terms
- Source date: 28 August 2025; terms last modified 9 November 2021
- Confidence: high for the first quote; medium on applying the caching clause to a user's own data.
- For Vantage: get the user's permission to store history. Personal: Low. Paid: Medium.

### RULE-18 Google's user data policy limits how user data is used
- Evidence: "Limit your use of data to providing or improving user-facing features that are prominent in the requesting application's user interface". Transfers are allowed only for listed reasons, with consent for feature use; no selling data or using it for ads; humans may not read it except in listed cases. The rules cover derived data too. The Limited Use section applies to scopes Google designates as sensitive or restricted.
- Source: https://developers.google.com/terms/api-services-user-data-policy
- Source date: last updated 15 February 2024
- Confidence: high on text; we did not confirm how Google classifies the Search Console scope.
- For Vantage: treat it as covered. Use the read-only scope, publish a privacy policy, send data to model providers only for visible features with consent, and support deletion. A public app may need OAuth verification. Personal (own property): Low. Paid: Medium.

## Before any paid release

1. Apply to Reddit for commercial approval, or remove Reddit data from the paid product (RULE-01, 02).
2. Get AnyAPI's written account of how it obtains Reddit and X data, and its deletion signal (RULE-03, 07, 09).
3. Choose the official X API and confirm whether Enterprise is required (RULE-10).
4. Build retention, deletion and no-training controls (RULE-06, 07, 11, 18).
5. Re-read after 12 and 17 January 2027 and after the March 2027 Reddit cutoff.

## What we could not verify

- Full text of the X Developer Agreement, X pricing page, X developer guidelines, the Reddit registration page and the r/modnews post (search excerpts only).
- The exact day in March 2027 when Reddit public API access ends, and official wording for that date and for 31 October 2026.
- Whether Reddit treats model scoring or summarising as prohibited, and whether it will approve a small tool.
- How AnyAPI or Firecrawl obtain Reddit and X data, and whether either holds a licence.
- What the January 2027 X terms change about scraping.
- The licence status of HN API content for commercial use.
- Google's scope classification and verification requirements for Search Console.
- Non-US law, including GDPR and UK GDPR duties for stored community data. Not researched.
