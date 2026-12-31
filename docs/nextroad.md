# Vantage: the next road

Written 30 December 2026. Replaces draft v4, which is in git history at `6f79b1b`.

Every market claim links to a file in [docs/research](research/). IDs such as ICP-04 point to the entry in that file, with its source, date and confidence. Lines marked *(judgement)* are choices, not findings.

**The plan in short:** prove that Vantage can pick the few threads worth answering, using Liam as the only customer, in February. January is for building the first-run experience and improving the picks. Vantage launches in March only if the test passes, the case study is written and ten founders want a pilot.

Three things decide whether this works, and none of them is more features:

1. **Labels.** There are none yet ([CZ-02](research/client-zero-baseline.md)). Without them no experiment can say which version is better.
2. **Reddit's permission.** A paid product needs it in writing ([RULE-02](research/platform-rules.md)).
3. **Freshness.** Reddit comment activity falls about 60% after the first hour, by one vendor's count ([CLG-12](research/proof-community-growth.md)), and only 3 of 25 results in our live check were under a day old ([CZ-04](research/client-zero-baseline.md)).

## 1. The promise

> Every day, Vantage shows you the few developer conversations worth your reply, tells you why it held back the rest, and keeps a record of what came of it.

It does not promise customers, rankings or citations. No trustworthy figure for sign-ups per reply exists ([community growth, numbers table](research/proof-community-growth.md)), and nothing shows that commenting in a thread earns an AI citation ([GEO-04](research/proof-geo-gsc.md)).

## 2. Who it's for, and the position

**First customer: a solo or two-person founder with a live product who already finds and answers threads by hand** (segment A, [ICP-21](research/icp.md)).

- It takes real time. Two founders report 1 to 3 hours a day on searching, reading and replying ([ICP-04](research/icp.md)). That's thin evidence, so ask about it in the January conversations.
- They already pay for tools in the $13 to $50 range, or see them priced there ([ICP-17](research/icp.md)). How many pay is unknown.
- Their complaints are noise, weak drafts and bans ([ICP-19](research/icp.md)).
- They need an aged account that takes part under their own name. New accounts get removed ([ICP-05](research/icp.md)).

**Second: new solo builders and vibecoders** (segment B, [ICP-22](research/icp.md)). They hurt just as much but have less money, and often can't use a good thread because their account is too new.

Search Console history and page count are recorded, not required. No evidence supports the draft's thresholds ([ICP-23](research/icp.md)).

**Position: the thread finder that tells you what not to answer.** It scored best of four angles ([positioning.md](research/positioning.md)). None of the tools we checked gives a written reason for leaving a thread alone. The closest, EarShots, gives reasons for muted noise ([COMP-EARSHOTS-02](research/competitors.md)) and starts at $249 a month ([COMP-EARSHOTS-01](research/competitors.md)).

**Moat: none today.** The bet is that a founder's recorded decisions and outcomes become one ([POS-05](research/positioning.md)). Data access won't, because the platforms are closing it ([RULE-04](research/platform-rules.md)).

## 3. The smallest product that proves it

One screen, once a day:

1. **At most five threads**, newest first. Fewer is fine, and none is an honest answer.
2. **For each: why it's worth it**, what has already been said, the point only this founder can add, evidence for that point, and the community's rules.
3. **A count of what was held back**, with the reason for each. The four reasons are already in the code ([CZ-03](research/client-zero-baseline.md)).
4. **One tap:** worth answering, or not and why. That tap is the label.
5. **An outcome line** for each reply: posted, answered, removed, visit, conversation, sign-up.

The founder writes every word. Hacker News is links and research only, because the site bans AI-edited text ([RULE-14](research/platform-rules.md)).

**Liam added on 31 December:** an onboarding chat, one inbox for every platform, visual answers to ten business questions, and suggested prompts. See the [design](onboarding-workspace.md). They support the daily five; they don't replace that screen as the test.

**SEO and GEO in this version** are one small loop: a question that turns up in three or more threads becomes a page idea, and Liam decides whether to write it. Pages come before clever GEO formatting because:

- A company's own pages make up most AI citations; third-party sites matter more for developer tools ([GEO-05](research/proof-geo-gsc.md)).
- Being found and having a title that matches the question matter far more than page tricks ([GEO-09](research/proof-geo-gsc.md)).
- GEO rewriting recipes mostly fail to reproduce ([GEO-08](research/proof-geo-gsc.md)).
- For GitHub, repo front pages and Markdown docs are what gets cited ([GEO-06](research/proof-geo-gsc.md)).

Articles, comparisons and case studies are Vantage's own marketing for now (section 6). They become a product feature only if the pages we write for ourselves bring visits. *(judgement)*

## 4. What to cut

| Cut or park | Why |
|---|---|
| Search Console as the core of the product | Now part of onboarding, but skippable. Small sites hide a median 78.8% of clicks' queries ([GSC-06](research/proof-geo-gsc.md)); no evidence its picks beat guessing ([GSC-07](research/proof-geo-gsc.md)). Don't make the product depend on it. |
| Weekly brief | Threads go stale in hours ([CLG-12](research/proof-community-growth.md)). Daily, with a weekly summary at most. |
| The 10-question AI-visibility panel | Noise. Around 50 questions are needed, and moves under 14 points mean nothing ([GEO-11](research/proof-geo-gsc.md)). |
| Finished reply drafts as a selling point | Nearly everyone has them ([competitors.md](research/competitors.md)), and many communities ban AI text ([CLG-21](research/proof-community-growth.md)). Give evidence and an outline. |
| Launching paid Reddit and X search without permission | Liam decided to keep both: nobody signs up for this kind of tool without them. Selling on Reddit data without a contract is still a high risk ([RULE-02](research/platform-rules.md)), so permission or a licensed source has to be in place before anyone pays. |
| Rebuilding the foundations (14 items in the draft) | One user doesn't need them. The spend gate, claim checks and queue already exist in this repo. *(judgement)* |
| A hand-curated library of GEO papers | Replaced by a [Neon function](onboarding-workspace.md) that keeps one current, sourced position per topic. |
| llms.txt work | No measured effect on citations ([LLM-01](research/proof-geo-gsc.md)). |
| Free tier and lifetime deals | Free alerts already exist ([PRICE-09](research/pricing.md)); lifetime buyers cost money forever ([PRICE-14](research/pricing.md)). |

## 5. Pricing

**$49 a month, monthly, flat, with a stated cap. No free tier, no overage, no lifetime deal** ([pricing.md recommendation](research/pricing.md)). No source proves $49. Most tools that score threads start there, but Needle and RedReplier start at $19 ([PRICE-02](research/pricing.md)), so the pilot has to show that a good "no" is worth the difference. $49 also leaves room for data costs, such as $15 a month per user for 100 X posts a day at official prices ([PRICE-18](research/pricing.md)).

**Test it by hand after 1 March.** Offer ten founders a 30-day pilot at $49, paid up front. *(judgement on all thresholds)*

| Result | Next step |
|---|---|
| At least 5 pay, 3 renew, and each renewer got a thread a week worth acting on | Build self-serve billing, with a 14-day trial that asks for a card. Such trials convert around 30%, against under 6% without a card ([PRICE-06](research/pricing.md)) |
| Fewer than 3 pay, mainly over price | Retest at $29 with narrower coverage |
| Fewer than 3 pay for another reason | Price isn't the problem. Don't discount |
| Measured cost above $15 a user a month | Raise to $79 or drop a source |

Plan for losing 6% to 7% of customers a month at this price ([PRICE-16](research/pricing.md)).

## 6. Launch channels

In order. Nothing here is automated: Liam posts.

1. **Answering threads where Liam already has standing.** This is also the product test. Expect small numbers: helping in threads was how 13% of a hand-read sample got their first customer, and the median first customer took 28 days ([CLG-05](research/proof-community-growth.md)).
2. **Pages that answer the questions the radar keeps finding**, one a week. Start with people left behind by closed tools: GummySearch dropped Reddit, and users report their old data was deleted on 1 December ([ICP-20](research/icp.md)).
3. **The Client Zero write-up**, with the failures in it. Published proof in this field is thin even at large companies ([CLG-01](research/proof-community-growth.md)), so honest numbers would stand out. *(judgement)*
4. **Personal invitations** to ten founders for the pilot.
5. **One Show HN**, only once people can try it. The median post gets 2 points and no comments ([CLG-19](research/proof-community-growth.md)), so treat it as a free ticket, not a launch.

**Don't use:** r/SaaS, which bans posts about this kind of tool ([ICP-07](research/icp.md)); high-volume X replies, where a typical reply gets 10 to 56 views ([CLG-13](research/proof-community-growth.md)); or a Product Hunt spike, which often brings votes and not users ([ICP-02](research/icp.md)).

## 7. Client Zero: what counts as success

The five conditions in [issue #92](https://github.com/sodown4thecause/vantage-vinext/issues/92) stay exactly as written ([CZ-01](research/client-zero-baseline.md)).

| Measure | Pass | How it's counted |
|---|---|---|
| Threads worth answering in 28 days | at least 20 | Liam's tap |
| Share of the daily top five worth answering | at least 50% | taps over cards shown |
| Against 15 minutes of manual search or Lurk | at least 1.5 times | proposed: 8 paired days, manual search done first |
| Replies with a recorded outcome | at least 10, across 3 kinds of outcome | outcome line |
| Unsupported claims posted | 0 | claim check plus Liam |

**The second one is the real test.** Twenty good threads out of 140 cards would pass the first condition at only 14% precision. With 140 cards, a measured 50% is accurate to about 8 points either way. For comparison, one Syften user found about 2% of alerts worth acting on ([PRICE-12](research/pricing.md)).

Two definitions to settle before 1 February, because #92 leaves them open:
- On days with fewer than five cards, count the cards shown. An empty day is reported, not scored.
- "3 outcomes" is read here as three different kinds of outcome. Liam should confirm.

**Health targets.** These don't decide the verdict, but they show early whether it will mean anything. *(judgement)*

| Measure | Target |
|---|---|
| Cards answered | at least 25 in week 1, and 110 of up to 140 by the end |
| Time to answer the day's cards | under 5 minutes |
| Age of a thread when shown | median under 12 hours |
| Replies posted | 1 or 2 a day at most |
| Removed or locked replies | under 10% |
| Data and model cost | under $15 for the month, run as one user |

Sign-ups are recorded but not a target. With under 100 replies, one sign-up swings any rate.

## 8. January to build, February to test

On 31 December 2026 Liam moved the test about a month later. This plan reads that as **Monday 1 February to Sunday 28 February, with the verdict on Monday 1 March**. Issues #92 and #181 say the same.

**Two things January must not waste:**
- The radar needs labels, so the five cards a day start now, not in February.
- Reddit starts removing unregistered apps on 12 January ([RULE-04](research/platform-rules.md)).

**The tested version is frozen on 31 January.** After that, experiments run beside it on their own data and can only suggest changes. A safety fix is the one exception; it is logged and splits the results.

### Week 1, 31 December to 10 January: working on staging
- Agent: rehearse the pending migrations on a Neon branch, apply them to staging, and turn on the experiment schedules and the guidance function.
- Agent: ship the onboarding chat, visual answers, inbox and suggested prompts ([design](onboarding-workspace.md)).
- Liam: go through onboarding as a new user, connect Search Console, and start answering five cards a day.
- Liam: ask Reddit for commercial approval, and ask AnyAPI in writing where its Reddit and X data comes from.
- **Check on 10 January:** at least 25 cards answered. If not, fix the review before anything else.

### Week 2, 11 to 17 January: sources
- 12 January: check Reddit data still arrives, that day. 17 January: reread X's new terms ([RULE-09](research/platform-rules.md)).
- Experiments: search phrases for each segment, Reddit against X, and each forum searched on its own ([why](search-sources.md)).
- **Check on 17 January:** at least 25% of cards worth answering. Below that, the sources are wrong and thresholds won't rescue it.

### Week 3, 18 to 24 January: judgement
- With 30 labels, compare the strict gate with the current one, and Jev with OpenJev on the same threads.
- Evidence-first brief against the current one, judged blind in both orders.
- Liam: talk to five segment A founders about how they pick threads today. No selling.

### Week 4, 25 to 31 January: freeze
- Liam picks which winning experiments to adopt. Each still has to pass the blind evaluation and lift gate in `lib/learning`.
- One full practice day, then freeze on 31 January.

### 1 to 28 February: Client Zero
- Five cards a day. Eight paired days of manual search, done before opening Vantage.
- **Check on 7 February:** 25 cards answered. **21 February:** 5 replies with outcomes, and no unsupported claims.
- Liam shows the product to founders and records who wants a pilot. No Reddit or X data is sold.
- Agent: draft the case study from recorded numbers, including failures.

### 1 March: launch or not
**Vantage launches only if all three are true:**
1. The test passes the five conditions in section 7.
2. The case study is written and every number in it can be traced.
3. Ten founders have said they want a pilot. A yes counts when they name a start date; a like or "sounds cool" doesn't. *(judgement)*

If one is missing, there is no launch. Fix that one thing and set a new date.

## 9. Risks and when to stop

| Risk | Evidence | What we do | Stop or change when |
|---|---|---|---|
| Nobody labels the cards | [CZ-02](research/client-zero-baseline.md) | Five cards, one tap, five minutes | Under 25 by 7 February: pause experiments. Under 60 by 21 February: the test can't give a verdict, so call it off rather than guess |
| Reddit closes the door | [RULE-01 to RULE-05](research/platform-rules.md) | Ask now; report each source separately; no Reddit data in a paid pilot without approval | No approval, and fewer than 10 worthwhile threads came from elsewhere: don't sell a thread finder |
| Our own data route breaks platform terms | The free Reddit and X searches aren't official access and come with no consent ([CZ-09](research/client-zero-baseline.md), [RULE-09](research/platform-rules.md)) | Liam decided on 31 December to keep them on. Personal test only, at low volume | Before anyone pays: move to official or licensed access, or drop the source |
| Threads aren't good enough | [CZ-04, CZ-05](research/client-zero-baseline.md) | Test search phrases and sources before thresholds | 28 February: under 20 good threads, or no better than manual search: stop |
| Threads are good but not consistently | #92 | One more 28-day run with a changed gate | Second run also under 50%: stop |
| Replies get Liam removed or banned | [CLG-11](research/proof-community-growth.md) | Show the rules; 1 or 2 replies a day; disclose the product | Two removals in one community: leave it. Any ban: pause all replies |
| "It's just AI spam" | [ICP-06](research/icp.md), [CLG-22](research/proof-community-growth.md) | No finished drafts; HN is read-only | A moderator complaint: stop there and publish what happened |
| Buyers build it themselves | [ICP-24, ICP-27](research/icp.md) | Sell judgement and history, not alerts | Fewer than 3 of 10 pay |
| Experiments fool us | About 20 looks a day for two months | A change needs its last 3 results on different data to all win, on 3 days, then the blind gate and Liam | Any change goes live without approval: turn the schedules off |
| A cheap rival copies the "no" | [competitors.md, threats](research/competitors.md) | Watch competitor pages weekly | Copied under $50, and founders can't tell us apart: rethink the position |

## 10. Later niches

The same pain shows up here. Don't widen the customer now.

- **Freelancers looking for work.** One user of a Reddit alert app won two clients from it ([icp.md, later niches](research/icp.md)). Low confidence, but the pay-off per thread is the clearest.
- **Agencies and GEO consultants.** An agency complained that ChatGPT names its competitors ([icp.md, later niches](research/icp.md)). They could pay more, but would want volume. Low confidence.
- **Open-source maintainers.** Real pain, no sign of payment ([icp.md, later niches](research/icp.md)).
- **Mobile and indie game developers.** Their problem is the app store, not threads ([icp.md, later niches](research/icp.md)). Low confidence.

## What changed from the draft, and why

| Draft v4 | Now | Why |
|---|---|---|
| Test starts in January | Test runs 1 to 28 February, verdict 1 March | Liam's decision, 31 December. January goes to building and labels |
| Founder at a 1 to 50 person B2B firm, with Search Console history and 20 or more pages | Solo or two-person founder with a live product, replying by hand | The claim isn't supported ([ICP-23](research/icp.md)) |
| A weekly "B2B demand desk" joining threads and Search Console | A daily thread finder that says no | Best of four angles ([POS-01, POS-04](research/positioning.md)); weekly is too slow ([CLG-12](research/proof-community-growth.md)) |
| Search Console is the only integration and drives the pages | Offered in onboarding, never required | Little query data on small sites ([GSC-06](research/proof-geo-gsc.md)) |
| Name X and Reddit at the top of the landing page | Keep both as the core; settle permission before anyone pays | [RULE-02, RULE-09](research/platform-rules.md) |
| Listening "where platform terms allow", through AnyAPI | Treated as a risk that can end the product | A provider in the middle doesn't give permission, and its terms put the liability on us ([RULE-03](research/platform-rules.md)). The free routes used in the test can't serve customers ([CZ-09](research/client-zero-baseline.md)) |
| Reply in the founder's voice, ready to approve | Evidence and an outline; the founder writes | Bans on AI text ([CLG-21](research/proof-community-growth.md)) |
| GEO check with 10 questions | About 50 questions, run as an experiment | [GEO-11](research/proof-geo-gsc.md) |
| $49 to $79 pilots, ten of them, within the 90-day plan | $49, ten founders, only after the verdict | [pricing.md](research/pricing.md); billing waits for the verdict ([CZ-01](research/client-zero-baseline.md)) |
| A separate Client Zero design: three arms, 28 days plus 28 of follow-up | Issue #92 as written | The test was already agreed ([CZ-01](research/client-zero-baseline.md)) |
| Phase 0 builds 14 foundations first | Prove thread quality first | One user, five days |
| No Neon Functions as a second scheduler | Neon Functions run experiments and reports only | The Cloudflare Worker still owns every scan, so there is one scan scheduler |
| 30 interviews in 30 days | Five conversations in January, ten pilot commitments in February | Liam's time goes to labels first *(judgement)* |

Kept from the draft: a person writes and posts every reply, "no" is a real answer, every claim needs a receipt, spend is capped, and a likes count is not a customer.

## Not known

- Whether anyone will pay for this. No customer has been asked.
- Whether Reddit will approve it.
- Whether the gate agrees with Liam. No labels exist.
- How long a founder keeps this habit up ([CLG-25](research/proof-community-growth.md)).
