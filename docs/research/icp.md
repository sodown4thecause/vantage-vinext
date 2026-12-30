# Vantage ideal customer profile: evidence and segments

Research date: 30 December 2026.

Vantage finds Reddit, X and Hacker News conversations worth joining and helps with SEO/GEO. The user writes every reply. The ICP under study is developers, vibecoders and tech/AI founders.

## Method and limits

- Firecrawl only: web search, page scrapes, and Firecrawl's ScrapeCreators provider for Reddit posts, comments and subscriber counts. Nothing was posted. No logged-in browser.
- ScrapeCreators is a third-party Reddit reader. See ICP-16: Reddit's policy requires approval for commercial data use, so this route is not a basis for the product.
- "Snippet only" means I saw a search excerpt, not the page.
- Reddit posts over-represent people who are stuck and people selling a tool. Many "I had this pain" posts end in a product link. Treat those as medium at most.
- No interviews. Segment scores are my judgement on top of the evidence.

## Short answer

1. Start with solo or two-person founders who have a live product and already reply in communities by hand. They have the clearest time cost. Their willingness to pay is only moderate.
2. The draft claim (1-50 person B2B, GSC history, 20+ indexed pages, active presence) is **not established**. "Active presence" is supported. The GSC and page-count conditions have no evidence either way.
3. The two largest risks are outside the ICP: Reddit is closing public API access by March 2027 (ICP-16), and r/SaaS bans posts about this product category (ICP-07).

## Pain right now

### ICP-01 Shipping is no longer the hard part; getting seen is
- Evidence: An engineer with over 10 years' experience launched and got 0 users (Q01). HN commenters say marketing is now the hard part (Q03, Q04).
- Source: https://www.reddit.com/r/SaaS/comments/1ydfee0/launched_my_first_saas_got_0_users/ ; https://news.ycombinator.com/item?id=48942488 ; https://news.ycombinator.com/item?id=47800507
- Source date: 5 Dec 2026; 17 Jul 2026; 16 Apr 2026
- Confidence: high. Independent people on two platforms, many similar threads.

### ICP-02 A launch spike often does not become users
- Evidence: One Product Hunt poster reports #1 Product of the Day and almost no real trials (Q06). Another reports 500 signups and 4 paying customers (Q07, snippet only). A maker shipping 14 apps in eight days reports 84 visitors and $0.
- Source: https://producthunt.com/p/general/launched-on-product-hunt-and-got-1-but-got-0-real-users-what-did-i-do-wrong ; https://producthunt.com/p/general/we-planned-our-viral-launch-for-3-months-it-brought-us-500-signups-and-4-paying-customers-2 ; https://indiehackers.com/post/fourteen-small-web-apps-in-eight-days-0-revenue-the-numbers-so-far-ZvHM4ueSeIYuRve2glLz
- Source date: 16 Nov 2026; 2 Dec 2026; 9 Dec 2026
- Confidence: medium. Self-reported, unverified numbers.

### ICP-03 Solo founders lose the marketing time to building
- Evidence: A solo founder says marketing weeks turn into bug fixing (Q08). The thread had 276 comments. Replies suggest a fixed 60-90 minute daily distribution block.
- Source: https://www.reddit.com/r/indiehackers/comments/1yslxaf/how_do_you_actually_split_time_between_building/
- Source date: 24 Dec 2026
- Confidence: high for the problem. Some replies in the thread mention the writer's own product.

### ICP-04 Finding threads by hand takes real time
- Evidence: Founders report 1-2 hours each morning (Q09, snippet only) and 2-3 hours a day (Q10) on search, reading and replies. Another says nobody talks about how long the search takes (Q11, snippet only).
- Source: https://reddit.com/r/microsaas/comments/1sv673q/i_spent_2_weeks_replying_to_reddit_threads_as_my ; https://indiehackers.com/post/i-spent-3-months-doing-distribution-manually-before-building-agents-to-do-it-heres-what-i-d-do-differently-0dc84952c8 ; https://reddit.com/r/SideProject/comments/1s7oi4l/how_do_you_actually_get_your_first_users_when_you
- Source date: first two undated, fetched 30 Dec 2026; third 30 Mar 2026
- Confidence: medium. Several of these writers sell a tool for this.

### ICP-05 Bans and removals hit new builders first
- Evidence: A builder was banned after posting (Q12). One was auto-banned from about 8 subreddits in a week (Q13). Another lists account-age gates on Reddit, HN and GeekNews (Q14).
- Source: https://www.reddit.com/r/vibecoding/comments/1seq4l8/spent_2_months_building_my_app_posted_it_got/ ; https://www.reddit.com/r/SaaS/comments/1und8jr/i_got_autobanned_from_8_subreddits_in_a_week/ ; https://indiehackers.com/post/fourteen-small-web-apps-in-eight-days-0-revenue-the-numbers-so-far-ZvHM4ueSeIYuRve2glLz
- Source date: 7 Apr 2026; 4 Jul 2026; 9 Dec 2026
- Confidence: high. Consistent with platform rules (ICP-12 to ICP-15).

### ICP-06 AI-spam fatigue is strong and it lands on promoters
- Evidence: Users describe vendor pile-ons and bot replies (Q15, Q16). A builder reports anti-AI hostility even to sincere posts (Q17, snippet only).
- Source: https://www.reddit.com/r/CRMSoftware/comments/1xmw23k/tired_of_ai_slop_machines_farming_for_karma_and/ ; https://www.reddit.com/r/FoundersMarketing/comments/1xpijsv/does_reddit_marketing_actually_work_for_b2b_saas/ ; https://reddit.com/r/sideprojects/comments/1tyanqs/my_golf_app_got_me_2_paying_customers_and
- Source date: 3 Nov 2026; 7 Nov 2026; undated, fetched 30 Dec 2026
- Confidence: high. Matches moderator and HN rules.

### ICP-07 r/SaaS bans posts about tools that find or draft promotional replies
- Evidence: The moderators ban promotion, launches, feedback requests and recommendations for SaaS products made for promotional outreach, "lead/opportunity detection" or content generation, including tools that detect opportunities for comments. Violations may mean a permanent ban and a blacklisted URL (Q18). Vantage fits this description.
- Source: https://www.reddit.com/r/SaaS/comments/1u0z4vz/new_rule_banning_a_saas_product_category_no/
- Source date: 9 Jun 2026 (634 points, 491 comments)
- Confidence: high. Read the moderator announcement itself. I did not check whether the rule changed later.

### ICP-08 SEO/GEO confusion is real, especially after traffic shifts
- Evidence: A founder sees impressions +38% and clicks -22% and blames AI Overviews (Q19). A new app owner does not know where to start (Q20). A commenter says there is no fixed ChatGPT ranking (Q21).
- Source: https://www.reddit.com/r/FoundersMarketing/comments/1xptkyw/ai_seo_question_impressions_up_clicks_down_since/ ; https://www.reddit.com/r/SEO/comments/1ywcrp3/launched_an_app_and_feeling_lost_with_where_to/ ; https://www.reddit.com/r/SEO/comments/1yvo6f1/is_there_really_such_a_thing_as_a_chatgpt_ranking/
- Source date: 7 Nov 2026; 29 Dec 2026; 28-29 Dec 2026
- Confidence: medium. Small threads.

### ICP-09 Being missing from ChatGPT worries some founders, but I found mostly interested parties saying so
- Evidence: An HN poster says builders cannot see whether AI systems read or cite their site. Reddit "invisible in ChatGPT" posts mostly come from agencies or tool makers.
- Source: https://news.ycombinator.com/item?id=46907123 ; https://reddit.com/r/microsaas/comments/1u7htu4/an_ai_assistant_pretended_my_startup_didnt_exist (snippet only)
- Source date: 5 Feb 2026; undated, fetched 30 Dec 2026
- Confidence: low. Self-interested sources dominate.

## Where they are

### ICP-10 Reddit has the largest open pools; size is not permission
- Evidence: Subscribers on 30 Dec 2026:

| Subreddit | Subscribers |
|---|---|
| r/Entrepreneur | 5,329,949 |
| r/startups | 2,166,815 |
| r/ClaudeAI | 1,438,008 |
| r/SideProject | 963,024 |
| r/SaaS | 872,293 |
| r/SEO | 532,140 |
| r/vibecoding | 436,137 |
| r/microsaas | 233,455 |
| r/indiehackers | 207,877 |
| r/buildinpublic | 143,983 |
| r/lovable | 58,769 |
| r/SaaSMarketing | 43,254 |

- Source: ScrapeCreators `reddit/subreddit-posts`, e.g. https://www.reddit.com/r/SaaS/
- Source date: fetched 30 Dec 2026
- Confidence: high for counts. Subscribers are not active or buying users.

### ICP-11 HN, Indie Hackers, Product Hunt, X and Discord are secondary
- Evidence: HN has live "first users" and "how did you promote" threads in Apr, Jul and Dec 2026. Indie Hackers and Product Hunt have the same questions. X posts show vibecoders discussing zero usage (Q22, snippet only). A vendor page puts the Indie Hackers Discord at about 10k members (snippet only).
- Source: https://news.ycombinator.com/item?id=51031084 ; https://producthunt.com/p/general/how-do-you-get-your-first-100-users-after-a-quiet-product-hunt-launch ; https://x.com/i/status/2047725777660084445 ; https://launchwake.com/channels/discord-indie-hackers
- Source date: 24 Dec 2026; 20 Dec 2026; Apr 2026; undated, fetched 30 Dec 2026
- Confidence: medium for HN, PH and IH; low for X and Discord (I did not map X circles or read any server).

## Self-promotion rules

### ICP-12 Hacker News forbids generated and AI-edited text
- Evidence: Guidelines say not to use HN primarily for promotion, not to solicit votes, and Q23. Show HN is for things people can try; no landing pages.
- Source: https://news.ycombinator.com/newsguidelines.html ; https://news.ycombinator.com/showhn.html
- Source date: undated, fetched 30 Dec 2026
- Confidence: high. Official. Vantage must not draft HN comments.

### ICP-13 X bans automated keyword-search replies
- Evidence: Q24. AI reply bots need written approval. Scripting the website can get an account permanently suspended. A person writing and sending a reply is not what these rules describe.
- Source: https://help.x.com/en/rules-and-policies/x-automation
- Source date: page says updated April 2026
- Confidence: high. Official.

### ICP-14 Product Hunt bans upvote asking, bots and self-promo comments
- Evidence: "Self-promoting in comments will also be removed."
- Source: https://help.producthunt.com/en/articles/3615694-community-guidelines
- Source date: page metadata 11 Apr 2025
- Confidence: high. Official.

### ICP-15 Reddit rules are set per community
- Evidence: r/SaaS bans this product category (ICP-07). r/indiehackers allows one self-promo post with a flair (third-party summary, snippet only). r/startups titles routinely carry "I will not promote".
- Source: https://rankhog.com/subreddits/indiehackers ; https://www.reddit.com/r/startups/
- Source date: checked by that site 28 Nov 2026; fetched 30 Dec 2026
- Confidence: medium. I did not read each subreddit's rule page. Indie Hackers: I saw a vendor claim of no published rulebook (https://launchloop.dev/blog/how-to-launch-on-indie-hackers, snippet only).

## Platform risk

### ICP-16 Reddit is closing the access route a thread finder depends on
- Evidence: TechCrunch: public API access ends by March 2027, affecting social listening tools; RSS ended 13 Nov. Third-party summaries: new API requests stopped 31 Oct 2026, unregistered apps lose access from 12 Jan 2027. Reddit's policy: approval is required for any Reddit data, and Q25. It also prohibits unapproved scraping. A nine-year-old alerts app says it must shut down.
- Source: https://techcrunch.com/2026/09/30/reddit-is-killing-rss-feeds-ending-public-api-access-because-of-ai-bots ; https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy ; https://pryv.ai/guides/reddit-api-shutdown-january-2027 ; https://www.reddit.com/r/alerts_for_reddit/comments/1x9bopn/march_2027_reddit_api_changes_alerts_for_reddit/
- Source date: 30 Sep 2026; page updated about 17 Dec 2026; 23 Dec 2026 (snippet only); 18 Oct 2026
- Confidence: high for the closure and approval rule. Medium for the 12 January date.

## What they pay for

### ICP-17 Alerting is cheap or free
- Evidence: F5Bot: free; $12.99 (non-commercial); $49.99; $214.99. Syften: $29.95, $49.95, $119.95 per month, X monitoring +$40. F5Bot covers Reddit, HN and Lobsters.
- Source: https://f5bot.com/ ; https://syften.com/pricing
- Source date: fetched 30 Dec 2026
- Confidence: high for list prices. They do not show how many ICP users pay.

### ICP-18 AI-visibility trackers start at $29-95 and draw price complaints
- Evidence: Otterly $29 / $189 / $489 per month. Peec $95 / $245 / $495. A small startup says $99 does not make sense (Q26).
- Source: https://otterly.ai/pricing ; https://peec.ai/pricing ; https://www.reddit.com/r/SEO_for_AI/comments/1wniybh/why_the_hell_are_ai_visibility_tools_so_expensive/
- Source date: fetched 30 Dec 2026; fetched 30 Dec 2026; 22 Sep 2026
- Confidence: high for prices; medium for the complaint.

### ICP-19 The complaints are noise, weak drafts and ban risk
- Evidence: Keyword tools leave the user opening every post (Q27). A Redreach reviewer reports relevance problems, AI replies needing heavy editing and ban risk; that review ends by recommending an autopilot rival. A commenter says drafting is what gets accounts banned (Q28).
- Source: https://www.reddit.com/r/SideProject/comments/1xzzzgw/i_made_an_opensource_reddit_monitoring_tool_that/ ; https://www.reddit.com/r/GrowthHacking/comments/1y97xam/redreach_review_pros_cons_after_60_days/
- Source date: 19-20 Nov 2026; 30 Nov 2026
- Confidence: medium. Both threads are promotional.

### ICP-20 The research-tool leader left the market
- Evidence: Posts say GummySearch stopped sales in Nov 2025 and deleted user data on 1 Dec 2026, attributed to no commercial API agreement with Reddit. Several new clones are pitching its former users.
- Source: https://www.reddit.com/r/SaaSSolopreneurs/comments/1x20k7w/gummysearch_deletes_all_user_data_on_dec_1_heres/ ; https://reddit.com/r/microsaas/comments/1qw6hpw/i_tested_every_reddit_marketing_tool_in_2026_so
- Source date: 9 Oct 2026; 5 Feb 2026
- Confidence: medium. Not checked against GummySearch's own notice.

## Segments

Scores run 1 to 5. They are judgement. Total is an unweighted sum.

| Rank | Segment | Pain | Pay | Reach | Total |
|---|---|---|---|---|---|
| 1 | A. Solo/duo founder, live product, early revenue or users, replies by hand | 5 | 3 | 4 | 12 |
| 2 | B. Solo dev/vibecoder, new product, few or no users | 5 | 2 | 4 | 11 |
| 3 | C. Small B2B SaaS founder with an established site (GSC, indexed pages) and community presence | 3 | 4 | 2 | 9 |
| 4 | D. Founder or first marketer mainly worried about SEO/AI answers | 3 | 3 | 2 | 8 |
| 5 | E. Developer-tool and open-source builders, HN-centred | 3 | 1 | 3 | 7 |

If willingness to pay counts double: A 15, B 13, C 13, D 11, E 8.

### ICP-21 A: early founder already doing the work
- Evidence: Pain ICP-03, ICP-04, Q29. Pay ICP-17, ICP-19 (paid tools exist in this band; a user says they moved from GummySearch to paid F5Bot, Q27 thread). Reach ICP-10 (active threads), lowered by ICP-07.
- Source: as cited
- Source date: 2026
- Confidence: medium. Pain is well supported; "pays $X" is thin.

### ICP-22 B: new builder or vibecoder
- Evidence: Pain ICP-01, ICP-05, Q30. Pay low: Q31, ICP-24, ICP-25. Reach: large communities (ICP-10), but account-age gates and bans (ICP-05). Easy to reach is not easy to activate: with no account history, a found thread may be unusable.
- Source: as cited
- Source date: 2026
- Confidence: medium.

### ICP-23 C: established small B2B founder, and the draft-plan claim
- Evidence for: BOFU threads can work. One commenter, apparently speaking as a service provider, reports a client with 700+ users from Reddit (unverified). Search shifts hurt sites with history (Q19). Posters value accounts that have built up trust.
- Evidence against: A small B2B founder reports 0 customers after 90 days (Q32). Long sales cycles make attribution hard. Founder rooms are full of other sellers (Q33). One commenter says bots now answer bots there (Q16). Buyers may sit in niche Slack or Discord groups Vantage does not search.
- Source: https://www.reddit.com/r/FoundersMarketing/comments/1xpijsv/does_reddit_marketing_actually_work_for_b2b_saas/ ; https://www.reddit.com/r/b2bmarketing/comments/1sjqev0/i_tried_reddit_for_lead_gen_for_3_months_and_got/ ; https://www.reddit.com/r/SaaS/comments/1ucv7zx/every_b2b_founder_on_reddit/
- Source date: 6-9 Nov 2026; 12 Apr 2026; 22-23 Jun 2026
- Confidence: low.
- **Verdict on the claim:** C probably beats B on ability to pay. I found no evidence that it beats A. "Active personal presence" is well supported as a requirement (ICP-05). "GSC history" and "20+ indexed pages" may be needed for the SEO features to show anything, but that is a product constraint, not demand evidence. Nothing I found speaks to 10-50 person teams. Better first test: **recruit A, require an aged account with real history, and record GSC/pages as an attribute. Do not use them as a gate.** Compare A and C on weekly use and payment.

### Segments D and E
- D: ICP-08, ICP-09, ICP-18. Pay is capped by DIY (ICP-24). Reach is weak because I could not identify where they gather apart from SEO forums.
- E: Pain Q05 and Q04. HN forbids generated text (ICP-12). One HN commenter offers free open-source social listening (ICP-25).

## Later niches

Same pain appears here. Do not widen the ICP now.

- Freelancers finding clients: a user of Reddit alerts reports winning 2 clients from job alerts. https://www.reddit.com/r/alerts_for_reddit/comments/1x9bopn/march_2027_reddit_api_changes_alerts_for_reddit/ (8 Nov 2026). Low confidence.
- Marketing agencies and GEO consultants: an agency says ChatGPT names its competitors (snippet only). https://reddit.com/r/DigitalMarketing/comments/1sk4qli/i_run_a_digital_marketing_agency_and_chatgpt (undated). Low.
- Open-source maintainers: Q05; also https://www.reddit.com/r/AskProgramming/comments/1x5368u/how_do_you_guys_promote_your_opensource_projects/ (13 Oct 2026). Medium for pain, no payment evidence.
- Mobile app and indie game developers: a solo developer reports App Store browse traffic falling about 90% in three days. https://www.reddit.com/r/AppStoreOptimization/comments/1ygnbvm/browse_traffic_fell_about_90_in_three_days_a/ (9 Dec 2026). Low; not a thread-finding signal.

## Counter-evidence: why they may not pay, will build it, or churn

### ICP-24 They build it themselves
- Evidence: A two-hour, $30 AI-visibility tracker (Q34). A non-developer marketer stopped buying tools (Q31). Free Claude marketing skills and open-source Reddit monitors are being shared.
- Source: https://www.reddit.com/r/SEO_for_AI/comments/1yky6ma/ai_visibility_tools_arent_worth_it_for_most/ ; https://www.reddit.com/r/ClaudeAI/comments/1x4rie8/im_a_nondev_marketer_and_i_stopped_buying/ ; https://www.reddit.com/r/claudeskills/comments/1xfin3f/i_built_14_free_marketing_skills_for_claude_code/
- Source date: 14 Dec 2026; 13 Oct 2026; 26 Oct 2026
- Confidence: high that DIY is common. Commenters on the tracker say data quality is the hard part.

### ICP-25 Free substitutes cover the basic job
- Evidence: F5Bot free tier; manual monthly prompt checks (Q35); OpenMagpie, open-source social listening, offered so builders need not pay.
- Source: https://f5bot.com/ ; https://www.reddit.com/r/SEO_for_AI/comments/1yky6ma/ai_visibility_tools_arent_worth_it_for_most/ ; https://news.ycombinator.com/item?id=50944201
- Source date: fetched 30 Dec 2026; 15 Dec 2026; 17 Dec 2026
- Confidence: high.

### ICP-26 The channel may not convert, so they churn
- Evidence: Q32 (0 customers), Q16 (bots), and a solo dev whose growth is nearly all paid ads (Q36). A micro-SaaS founder says free usage told them nothing about who would pay.
- Source: https://www.reddit.com/r/b2bmarketing/comments/1sjqev0/i_tried_reddit_for_lead_gen_for_3_months_and_got/ ; https://www.reddit.com/r/startups/comments/1yt2u13/40000_rankings_in_and_i_still_cant_grow_without/ ; https://www.reddit.com/r/microsaas/comments/1yr7268/4_weeks_after_launch_9_signups_0_paying_customers/
- Source date: 12 Apr 2026; 25 Dec 2026; 22 Dec 2026
- Confidence: medium.

### ICP-27 "We will just rebuild it with AI" is showing up as churn
- Evidence: One SaaS seller says 3 customers did this (Q37). The top reply argues B2B buyers pay for responsibility and operations, not just code.
- Source: https://www.reddit.com/r/SaaS/comments/1ysq8bw/saas_founders_have_your_users_ever_cancelled_with/
- Source date: 24 Dec 2026
- Confidence: medium.

### ICP-28 Early builders have little money or need
- Evidence: A $3 video starter plan got no users in the launch-zero thread; a commenter blames the upfront paywall. Several HN and IH posters report $0 revenue.
- Source: https://www.reddit.com/r/SaaS/comments/1ydfee0/launched_my_first_saas_got_0_users/ ; https://news.ycombinator.com/item?id=51031084
- Source date: 5 Dec 2026; 24-28 Dec 2026
- Confidence: medium. This is inference about budget, not a stated refusal to pay for Vantage.

## What people said

Our paraphrases, so no community text is copied here. No usernames. Follow the link for the original. Q23 to Q25 are official rules, quoted. "r/" means Reddit.

| ID | What they said | Where | Date |
|---|---|---|---|
| Q01 | Launched at last and got no users | [r/SaaS](https://www.reddit.com/r/SaaS/comments/1ydfee0/launched_my_first_saas_got_0_users/) | 5 Dec 2026 |
| Q02 | Kept adding features after launch while almost nobody used the core product | [r/microsaas](https://www.reddit.com/r/microsaas/comments/1yr7268/4_weeks_after_launch_9_signups_0_paying_customers/) | 22 Dec 2026 |
| Q03 | Says marketing is the hard part now that ideas and code are easy | [HN](https://news.ycombinator.com/item?id=48942488) | 2026 (thread 17 Jul) |
| Q04 | Finds getting ten real developers to look at a repo harder than writing it | [HN](https://news.ycombinator.com/item?id=47800507) | 2026 (thread 16 Apr) |
| Q05 | Surprised by how much time goes into making people aware the software exists | [HN](https://news.ycombinator.com/item?id=51031084) | Dec 2026 |
| Q06 | Got upvotes and congratulations at launch, but almost nobody tried the product | [Product Hunt](https://producthunt.com/p/general/launched-on-product-hunt-and-got-1-but-got-0-real-users-what-did-i-do-wrong) | 16 Nov 2026 |
| Q07 | Whole launch produced four paying customers (snippet only) | [Product Hunt](https://producthunt.com/p/general/we-planned-our-viral-launch-for-3-months-it-brought-us-500-signups-and-4-paying-customers-2) | 2 Dec 2026 |
| Q08 | Plans a marketing week, then finds bugs and fixes those instead | [r/indiehackers](https://www.reddit.com/r/indiehackers/comments/1yslxaf/how_do_you_actually_split_time_between_building/) | 24 Dec 2026 |
| Q09 | Spent 1-2 hours each morning searching and reading, mostly irrelevant threads (snippet only) | [r/microsaas](https://reddit.com/r/microsaas/comments/1sv673q/i_spent_2_weeks_replying_to_reddit_threads_as_my) | undated, fetched 30 Dec 2026 |
| Q10 | Spent at least 2-3 hours a day on it while still shipping features | [Indie Hackers](https://indiehackers.com/post/i-spent-3-months-doing-distribution-manually-before-building-agents-to-do-it-heres-what-i-d-do-differently-0dc84952c8) | undated, fetched 30 Dec 2026 |
| Q11 | Says the usual advice to find people complaining ignores how long that takes (snippet only) | [r/SideProject](https://reddit.com/r/SideProject/comments/1s7oi4l/how_do_you_actually_get_your_first_users_when_you) | 30 Mar 2026 (thread) |
| Q12 | Built for two months, posted to a few subreddits and was banned at once | [r/vibecoding](https://www.reddit.com/r/vibecoding/comments/1seq4l8/spent_2_months_building_my_app_posted_it_got/) | 7 Apr 2026 |
| Q13 | Blames commenting too fast and mentioning the app too often | [r/SaaS](https://www.reddit.com/r/SaaS/comments/1und8jr/i_got_autobanned_from_8_subreddits_in_a_week/) | 4 Jul 2026 |
| Q14 | Says channels gate on account age, not quality | [Indie Hackers](https://indiehackers.com/post/fourteen-small-web-apps-in-eight-days-0-revenue-the-numbers-so-far-ZvHM4ueSeIYuRve2glLz) | 9 Dec 2026 |
| Q15 | Says question threads fill with vendors and long, polished, empty replies | [r/CRMSoftware](https://www.reddit.com/r/CRMSoftware/comments/1xmw23k/tired_of_ai_slop_machines_farming_for_karma_and/) | 3 Nov 2026 |
| Q16 | Says the channel is now bots answering bots, and that personal emails still work | [r/FoundersMarketing](https://www.reddit.com/r/FoundersMarketing/comments/1xpijsv/does_reddit_marketing_actually_work_for_b2b_saas/) | 7 Nov 2026 |
| Q17 | Sees a lot of AI slop and a lot of anti-AI feeling (snippet only) | [r/sideprojects](https://reddit.com/r/sideprojects/comments/1tyanqs/my_golf_app_got_me_2_paying_customers_and) | undated, fetched 30 Dec 2026 |
| Q18 | Moderators say their communities should not be billboards | [r/SaaS moderators](https://www.reddit.com/r/SaaS/comments/1u0z4vz/new_rule_banning_a_saas_product_category_no/) | 9 Jun 2026 |
| Q19 | Impressions up 38%, clicks down 22%, average position about flat | [r/FoundersMarketing](https://www.reddit.com/r/FoundersMarketing/comments/1xptkyw/ai_seo_question_impressions_up_clicks_down_since/) | 7 Nov 2026 |
| Q20 | Unsure whether to start with backlinks or organic content | [r/SEO](https://www.reddit.com/r/SEO/comments/1ywcrp3/launched_an_app_and_feeling_lost_with_where_to/) | 29 Dec 2026 |
| Q21 | Says no fixed ChatGPT ranking exists, so a tool showing one position describes one prompt on one day | [r/SEO](https://www.reddit.com/r/SEO/comments/1yvo6f1/is_there_really_such_a_thing_as_a_chatgpt_ranking/) | 29 Dec 2026 |
| Q22 | Challenges readers to name a vibe-coded app they really use (snippet only) | [X](https://x.com/i/status/2047725777660084445) | Apr 2026 |
| Q23 | "Don't post generated text or AI-edited text. HN is for conversation between humans." | [HN guidelines](https://news.ycombinator.com/newsguidelines.html) | fetched 30 Dec 2026 |
| Q24 | "sending automated replies to posts based on keyword searches alone is not permitted." | [X automation rules](https://help.x.com/en/rules-and-policies/x-automation) | Apr 2026 |
| Q25 | "If you’d like to use Reddit data for commercial purposes, you’ll need Reddit’s explicit written approval first." | [Reddit Help](https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy) | about 17 Dec 2026 |
| Q26 | Says about $99 a month to track AI visibility makes no sense for a small startup | [r/SEO_for_AI](https://www.reddit.com/r/SEO_for_AI/comments/1wniybh/why_the_hell_are_ai_visibility_tools_so_expensive/) | 22 Sep 2026 |
| Q27 | Says most tools only match keywords, so you still open every post | [r/SideProject](https://www.reddit.com/r/SideProject/comments/1xzzzgw/i_made_an_opensource_reddit_monitoring_tool_that/) | 19 Nov 2026 |
| Q28 | Says drafting replies is what gets accounts banned | [r/SideProject](https://www.reddit.com/r/SideProject/comments/1xzzzgw/i_made_an_opensource_reddit_monitoring_tool_that/) | 20 Nov 2026 |
| Q29 | Says the choice is to spam and get banned, or to spend far too long hunting by hand (snippet only; poster sells a tool) | [r/SaaS](https://reddit.com/r/SaaS/comments/1qutzqv/i_spent_30_hours_a_week_manual_searching_reddit) | undated, fetched 30 Dec 2026 |
| Q30 | Says X feels like talking to nobody when starting from zero | [r/SideProject](https://reddit.com/r/SideProject/comments/1s7oi4l/how_do_you_actually_get_your_first_users_when_you) | 30 Mar 2026 |
| Q31 | A marketer who can't code stopped buying marketing tools because they can now build them | [r/ClaudeAI](https://www.reddit.com/r/ClaudeAI/comments/1x4rie8/im_a_nondev_marketer_and_i_stopped_buying/) | 13 Oct 2026 |
| Q32 | Tried Reddit for leads for three months and got no customers | [r/b2bmarketing](https://www.reddit.com/r/b2bmarketing/comments/1sjqev0/i_tried_reddit_for_lead_gen_for_3_months_and_got/) | 12 Apr 2026 |
| Q33 | Says every place with customers is full of founders selling the same way | [r/SaaS](https://www.reddit.com/r/SaaS/comments/1ucv7zx/every_b2b_founder_on_reddit/) | 22 Jun 2026 |
| Q34 | Built an AI-visibility tracker in two hours for $30 | [r/SEO_for_AI](https://www.reddit.com/r/SEO_for_AI/comments/1yky6ma/ai_visibility_tools_arent_worth_it_for_most/) | 14 Dec 2026 |
| Q35 | Runs about 20 fixed prompts by hand once a month, logged out | [r/SEO_for_AI](https://www.reddit.com/r/SEO_for_AI/comments/1yky6ma/ai_visibility_tools_arent_worth_it_for_most/) | 15 Dec 2026 |
| Q36 | Nearly all growth comes from Meta ads; organic is close to zero | [r/startups](https://www.reddit.com/r/startups/comments/1yt2u13/40000_rankings_in_and_i_still_cant_grow_without/) | 25 Dec 2026 |
| Q37 | Three customers cancelled to rebuild the product with AI | [r/SaaS](https://www.reddit.com/r/SaaS/comments/1ysq8bw/saas_founders_have_your_users_ever_cancelled_with/) | 24 Dec 2026 |

## What we could not verify

- How many people in any segment pay for a thread finder today, or their churn rates.
- Whether Reddit will approve Vantage for commercial data access, and whether third-party readers will keep working after March 2027.
- Whether the r/SaaS category ban is still in force today, and the current rule pages of other subreddits.
- X circles, Discord server activity and Indie Hackers traffic. No server was read.
- Any evidence for the "20+ indexed pages" or "GSC history" thresholds.
- Anything specific to 10-50 person companies.
- The user counts and revenue claims in individual posts.
- Whether accounts posting these complaints are human. Some Indie Hackers comments disclose that AI agents wrote them.

Credits used: 124 (sum of the credit figures Firecrawl reported; cap 1,600).
