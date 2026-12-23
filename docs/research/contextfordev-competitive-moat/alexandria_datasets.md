# Alexandria Datasets & Providers Relevant to ContextForDev

## Key Question 1: What Alexandria contracts exist for developer conversation sources and signals (fields, access/pricing, limits)?

### Takeaway
Alexandria has strong contract coverage for the highest-value public developer surfaces: Hacker News (official Firebase + Algolia APIs), Reddit (three provider options), Stack Exchange/Stack Overflow, dev.to, GitHub repos/issues/releases, Product Hunt, npm/crates.io/PyPI metadata, startup/job launches, and SEO/AI-answer visibility. It does **not** have contracts for public Discord/Slack conversations, Indie Hackers/Lobsters, global GitHub issue/discussion search, PyPI keyword discovery, or general tech-press/newswire search; those require direct scraping/APIs or other sources. Most contracts do not state a Firecrawl-credit price or rate limit, so pricing must be verified per call/receipt unless the contract explicitly quotes credits.

### Cited Findings

#### A. Hacker News — provider `news-ycombinator-com` (category `news`)
- Provider README says Hacker News public feeds/stories/comments/users/search and monthly “Ask HN: Who is hiring?” threads are read anonymously from the official Firebase API and the HN Algolia search API. [Source: /library/news/news-ycombinator-com/README.md](/library/news/news-ycombinator-com/README.md)
- **`posts/search`** — `/library/news/news-ycombinator-com/posts/search.md` [Source](/library/news/news-ycombinator-com/posts/search.md)
  - Inputs: `author`, `hits_per_page` (1–100, default 20), `min_comments`, `min_points`, `page` (0–999; `page * hits_per_page` must stay below 1000), `query` (title/url/author/comment text), `since`/`until` Unix time, `sort` (`relevance` or `date`), `story_id`, `type` (`story`, `comment`, `ask_hn`, `show_hn`, `job`, `poll`, `front_page`).
  - Returns: `count`, `hits` (object[]), `hits_per_page`, `nb_hits`, `nb_hits_exhaustive` (false when estimate), `nb_pages`, `next_cursor`, `numeric_filters`, `observed_at_ms`, `page`, `query`, `sort`, `source_url`, `tags`.
  - Limit: “Algolia serves at most 1000 hits per query.” [Source: /library/news/news-ycombinator-com/posts/search.md](/library/news/news-ycombinator-com/posts/search.md)
  - Recorded example hit fields include `author`, `comment_text`, `created_at`, `created_at_i`, `hn_url`, `id`, `num_comments`, `parent_id`, `points`, `story_id`, `story_title`, `story_url`, `tags`, `title`, `type`, `updated_at`, `url`. [Source: /examples/news-ycombinator-com/posts/search.json](/examples/news-ycombinator-com/posts/search.json)
- **`posts/get_comments`** — `/library/news/news-ycombinator-com/posts/get_comments.md` [Source](/library/news/news-ycombinator-com/posts/get_comments.md)
  - Inputs: `id` or `url` (requires at least one), `cursor`, `limit` (1–200, default 100), `max_depth` (1–50; 1 = direct replies only).
  - Returns: `comments` (object[]), `count`, `next_cursor`, `observed_at_ms`, `offset`, `root` (item the thread hangs from), `source_url`, `total_comments`.
- **`posts/get_item`** — `/library/news/news-ycombinator-com/posts/get_item.md` [Source](/library/news/news-ycombinator-com/posts/get_item.md)
  - Inputs: `id` or `url`. Returns: `api_url`, `by`, `dead`, `deleted`, `descendants`, `hn_url`, `id`, `kids`, `observed_at_ms`, `parent`, `parts`, `poll`, `score` (null for comments; API does not expose comment scores), `text` (HTML body), plus other item fields.
- **`posts/hiring_jobs`** — `/library/news/news-ycombinator-com/posts/hiring_jobs.md` [Source](/library/news/news-ycombinator-com/posts/hiring_jobs.md)
  - Inputs: `month` (`YYYY-MM`), `thread_id`, or `url`; `query` (all words, case-insensitive); `remote_only`; `limit` (1–100, default 25); `cursor`.
  - Returns: `jobs` (object[]), `thread`, `total_posts`, `deleted_posts`, `matched`, `offset`, `next_cursor`, `observed_at_ms`, `source_url`. Related `posts/hiring_threads.md` lists months. [Source: /library/news/news-ycombinator-com/README.md](/library/news/news-ycombinator-com/README.md)
- **Pricing/auth/rate:** Contract and provider README do not state Firecrawl credits, price, or an explicit rate limit. Do not assume free. [Source: /library/news/news-ycombinator-com/posts/search.md](/library/news/news-ycombinator-com/posts/search.md)

#### B. Reddit — three provider options
- **Fiber AI Reddit search** — `/library/social/fiber-ai/reddit/search.md` [Source](/library/social/fiber-ai/reddit/search.md)
  - Global Reddit post search across all subreddits. Inputs: `query` (required), `sort` (`relevance`, `new`, `top`, `comment_count`), `timeframe` (`all`, `day`, `week`, `month`, `year`), `nextPageToken`.
  - Returns `output.posts` with representative fields `id`, `title`, `author`, `subreddit`, `bodyText`, `permalink`, `url`, `score`, `commentCount`, `publishedAt`, `upvoteRatio`, `isOver18`.
  - **Pricing:** “2 Fiber credits per call. 10 Firecrawl credits per Fiber credit. Billed even when nothing is found: Fiber charges this lookup on every request” → 20 Firecrawl credits per call. `new` can include off-topic/outside-timeframe posts; check `publishedAt`. [Source: /library/social/fiber-ai/reddit/search.md](/library/social/fiber-ai/reddit/search.md)
- **Fiber AI Reddit post + comments** — `/library/social/fiber-ai/reddit/post-comments.md` [Source](/library/social/fiber-ai/reddit/post-comments.md)
  - Inputs: `postUrlOrId`, `nextPageToken`. Returns `output.comments` with fields such as `id`, `parentCommentId`, `author`, `bodyText`, `score`, `publishedAt`, `replyCount`, `permalink`. Same 2 Fiber credits = 20 Firecrawl credits per call, billed even when empty. [Source: /library/social/fiber-ai/reddit/post-comments.md](/library/social/fiber-ai/reddit/post-comments.md)
- **ScrapeCreators Reddit search** — `/library/social/scrapecreators/reddit/search-posts.md` [Source](/library/social/scrapecreators/reddit/search-posts.md)
  - Searches all Reddit for posts or comments. Inputs: `query` (required), `sort` (`relevance`, `new`, `top`, `comment_count`), `filter` (`posts` or `comments`; default `posts`), `timeframe` (`all`, `day`, `week`, `month`, `year`; post search only, refused with comments), `after`, `trim`.
  - Returns a list under `posts` plus `success`, `after`. “Fields are the vendor's own; vendor account fields are omitted.”
  - **Pricing:** “1 Firecrawl credits when ScrapeCreators charges its 1 credit; a cache hit or an uncharged empty page costs nothing.” [Source: /library/social/scrapecreators/reddit/search-posts.md](/library/social/scrapecreators/reddit/search-posts.md)
  - Search caveat: query is passed to Reddit search as sent; Reddit may match body text or subreddit name, stems words, and quoted phrases are not exact-phrase matches. [Source: /library/social/scrapecreators/reddit/search-posts.md](/library/social/scrapecreators/reddit/search-posts.md)
- **ScrapeCreators Reddit post comments** — `/library/social/scrapecreators/reddit/post-comments.md` [Source](/library/social/scrapecreators/reddit/post-comments.md)
  - Inputs: `url`, `cursor`, `trim`. 1 Firecrawl credit when charged; cache hit/uncharged empty free. Returns `comments` with fields `id`, `author`, `author_fullname`, `body`, `name`, `created_utc`, `created_at_iso`, `parent_id`, `url`, `replies`, `ups`, `downs`, `score` (contract says representative fields), plus `post`, `more`. [Source: /library/social/scrapecreators/reddit/post-comments.md](/library/social/scrapecreators/reddit/post-comments.md)
- **AnyAPI Reddit subreddit search** — `/library/social/anyapi/reddit/subreddit-search.md` [Source](/library/social/anyapi/reddit/subreddit-search.md)
  - Searches posts in a **single** subreddit. Inputs: `subreddit` (required, no `r/`), `query`, `sort` (`relevance`, `hot`, `top`, `new`, `comments`), `timeframe` (`all`, `year`, `month`, `week`, `day`, `hour`), `cursor`; output shaping via `fields`, `max_items`, `summary`, `jq` (these do not change price).
  - Returns generic envelope: `items`, `output` (record/list/null on miss), `provider`, `source`, `hint`; contract says fields are representative. **Price not stated in contract.** AnyAPI also lists `reddit/profile.md`, `reddit/user-comments.md`, `reddit/user-posts.md`. [Source: /library/social/anyapi/README.md](/library/social/anyapi/README.md)
- **Data-use caveat:** Contracts do not state Reddit content licensing or downstream redistribution rights; verify Reddit API/developer terms before storing or displaying.

#### C. Stack Exchange / Stack Overflow — provider `stackexchange-com`
- **`questions/search`** — `/library/social/stackexchange-com/questions/search.md` [Source](/library/social/stackexchange-com/questions/search.md)
  - One Stack Exchange site per call. Inputs include `q` (one term or up to 5 searched together), `tagged`, `nottagged` (max 5), `title`, `body`, `url`, `accepted`, `closed`, `include_body`, `fromdate`, `todate`, `min`, `max`, `min_answers`, `order`, `page`, `pagesize`, `site`, `key`. Requires at least one of `q`, `tagged`, `title`, `body`, `url`.
  - Returns: `questions` (object[]; bodies only with `include_body: true`), `count`, `has_more`, `observed_at_ms`, `page`, `query`, `quota`, `site`, `source_url`, `source_urls`, `terms`, `total`. `question_id` and `accepted_answer_id` feed `question` and `answer`.
  - README sites: `stackexchange.com`, `stackoverflow.com`, `serverfault.com`, `superuser.com`, `askubuntu.com`, `mathoverflow.net`, `stackapps.com`. “Quora is not covered.” [Source: /library/social/stackexchange-com/README.md](/library/social/stackexchange-com/README.md)
  - Other capabilities: `questions/accepted_answers.md`, `question.md`, `answers.md`, `answer.md`, `revisions.md`, `sites.md`. [Source: /library/social/stackexchange-com/README.md](/library/social/stackexchange-com/README.md)
  - **Pricing/rate:** No Firecrawl credit price stated in contract; response includes a `quota` object. [Source: /library/social/stackexchange-com/questions/search.md](/library/social/stackexchange-com/questions/search.md)

#### D. GitHub — provider `github-com` (plus release dataset)
- **`repositories/search_repos`** — `/library/software/github-com/repositories/search_repos.md` [Source](/library/software/github-com/repositories/search_repos.md)
  - Public repo search using GitHub search qualifiers (`language:`, `stars:>`, `topic:`, `org:`, `created:>` etc.). Inputs: `query`, `sort`, `order`, `page`, `per_page`.
  - Returns repository records with stars, forks, dates, etc.; `total_count` capped at 1000 reachable results (`page * per_page <= 1000`). “Keyless search is limited to 10 requests per minute per IP.”
- **`repositories/issues`** — `/library/software/github-com/repositories/issues.md` [Source](/library/software/github-com/repositories/issues.md)
  - One repository’s issues only. Inputs: `owner`+`repo` or `url`, `state`, `labels` (all must match), `sort`, `direction`, `page`, `per_page`, `include_pull_requests`. Pull requests excluded unless flag set; `pull_requests_excluded` reports dropped count.
  - Returns `issues` with `title`, `state`, `labels`, `assignees`, `milestone`, `comments`, `reactions_total`, `body`, timestamps, etc. No global GitHub issue/discussion search contract found.
- **`repositories/search_users`** — `/library/software/github-com/repositories/search_users.md` [Source](/library/software/github-com/repositories/search_users.md)
  - Public user/org search by text and qualifiers (location, language, followers, repos, created, type); returns `count`, `has_next`, `incomplete_results`, `next_page`, `observed_at_ms`, `page`, `per_page`, `query`, `sort`, `source_url`, `total_count`, `upstream_requests`; 1000-result cap.
- **Privacy/access:** Provider README: “No email or contact data is returned: GitHub's Acceptable Use Policy forbids selling users' personal information.” Keyless searches: 10/min/IP; `issue_counts` makes `1 + labels.length` search requests and allows at most 5 labels per call. [Source: /library/software/github-com/README.md](/library/software/github-com/README.md)
- **Release dataset `firecrawl-github-releases`** — `/library/developer/firecrawl-github-releases/releases/list.md` [Source](/library/developer/firecrawl-github-releases/releases/list.md)
  - Paged newest-first permissive OSS GitHub releases by `repo`, or by `since`/`until` range (up to 366 days without repo), optional SPDX `license` and `includePrereleases`, `limit`, `cursor`, `include`, `maxChars`.
  - Returns `records` with `dataset`, `snapshotId`, `id`, `docId`, `sourceUrl`, `title`, `docType`, `publishedAt`, `language`, `fields`, `markdown`, `text`, `license`; plus `total`, `nextCursor`.
  - Pricing: “Only records returned are billed; empty pages are free.” Credit amount not stated. [Source: /library/developer/firecrawl-github-releases/releases/list.md](/library/developer/firecrawl-github-releases/releases/list.md)
- Fiber AI also has a GitHub provider folder (`/library/social/fiber-ai/github/` with `repo-search`, `repo-contributors`, `user-repo-activity`, etc.); contracts not inspected/priced here. [Source: /library/social/fiber-ai/github/repo-search.md](/library/social/fiber-ai/github/repo-search.md)

#### E. dev.to — provider `dev-to`
- README: public, keyless Forem API. Capabilities under `/library/community/dev-to/articles/`: `list_articles.md`, `get_article.md`, `get_comments.md`. [Source: /library/community/dev-to/README.md](/library/community/dev-to/README.md)
- **`articles/list_articles`** — `/library/community/dev-to/articles/list_articles.md` [Source](/library/community/dev-to/articles/list_articles.md)
  - Filters: `tag`, `username` (author/org handle), `top=N` (most-reacted of last N days instead of newest), `page`, `per_page` (up to 100).
  - Returns rows with `id`, URL, `title`, `teaser`, author, organization, publication time, tags, reading time, reaction/comment counts (no body), plus `count`, `next_page`, `observed_at_ms`, `page`, `per_page`, `tag`, `top`, `username`.
- **`articles/get_article`** — `/library/community/dev-to/articles/get_article.md` [Source](/library/community/dev-to/articles/get_article.md)
  - By `url` or `username`+`slug`; returns author, canonical URL, full body as author’s Markdown (`content`), `edited_at`, tags, counts, cover image, `observed_at_ms`; `max_chars` truncates body.
- **`articles/get_comments`** — `/library/community/dev-to/articles/get_comments.md` [Source](/library/community/dev-to/articles/get_comments.md)
  - By `article_id`, `url`, or username+slug; returns comments flattened in thread order: `id`, parent id, depth, author, creation time, permalink, body as light Markdown, plus `count`, `observed_at_ms`. Deleted accounts have null author.
- **Pricing/rate:** No Firecrawl credit price or rate limit stated in contracts.

#### F. Product Hunt — provider `producthunt-com`
- **`products/search_products`** — `/library/apps/producthunt-com/products/search_products.md` [Source](/library/apps/producthunt-com/products/search_products.md)
  - Inputs: `query`, `page`. Returns `products` with name, tagline, product page, website, logo, review rating/count, followers; 20 per page; `observed_at_ms`, `page`, `query`.
- **`products/get_leaderboard`** — `/library/apps/producthunt-com/products/get_leaderboard.md` [Source](/library/apps/producthunt-com/products/get_leaderboard.md)
  - Daily/weekly/monthly launch leaderboard in Pacific time. Inputs: `date`, `period`, `topic`, `limit`, `cursor`.
  - Returns `launches` in rank order with upvotes, comments, daily/weekly/monthly rank, featured time, makers, topics, product+website; 20 per page with cursor; `total`, `observed_at_ms`.
- Other files: `get_product.md`, `list_category_products.md`; no comment-body capability was listed in the provider’s capability set. [Source: /library/apps/producthunt-com/README.md](/library/apps/producthunt-com/README.md)
- **Pricing/auth:** No price/rate/auth terms stated in contracts.

#### G. Package registries — npm, PyPI, crates.io
- **npm** provider `npmjs-com`:
  - **`packages/search_packages`** — `/library/apps/npmjs-com/packages/search_packages.md` [Source](/library/apps/npmjs-com/packages/search_packages.md)
    - Full-text registry search (`registry.npmjs.org/-/v1/search`), supports qualifiers (`keywords:cli`, `author:...`, `scope:types`, `not:deprecated`, `is:unstable`). Inputs: `query`, `cursor`, `size`; up to 250 hits/page.
    - Returns `results` with latest version, description, keywords, license, publisher, maintainers, publish date, links, weekly/monthly downloads, dependents count, npm quality/popularity/maintenance scores; `total`, `observed_at_ms`, `source_url`.
  - Other capabilities include `get_downloads.md`, `get_download_range.md`, `list_dependents.md`, `suggest_packages.md`, `get_package.md`, `list_owner_packages.md`. [Source: /library/apps/npmjs-com/README.md](/library/apps/npmjs-com/README.md)
  - **`get_downloads`** — `/library/apps/npmjs-com/packages/get_downloads.md` [Source](/library/apps/npmjs-com/packages/get_downloads.md): one or more packages over `period`; returns `results`, `source_urls`, `observed_at_ms`.
- **PyPI** provider `pypi-org`:
  - **`packages/recent_releases`** — `/library/apps/pypi-org/packages/recent_releases.md` [Source](/library/apps/pypi-org/packages/recent_releases.md)
    - Inputs: `project` or `feed`; returns latest 40 releases of one project, or site-wide latest 100 releases (`feed: updates`) or 40 newest projects (`feed: packages`). Fixed windows; no history beyond the feed.
    - Fields: `project`, `version`, `link`, `summary`/`description`, `author`, `published_at`, `title`.
  - Capabilities list: `changelog.md`, `files.md`, `project.md`, `provenance.md`, `recent_releases.md`, `release.md`, `stats.md`, `user_projects.md`. No keyword search capability listed. [Source: /library/apps/pypi-org/README.md](/library/apps/pypi-org/README.md)
  - **`stats`** — `/library/apps/pypi-org/packages/stats.md` [Source](/library/apps/pypi-org/packages/stats.md): PyPI-wide storage stats and 100 largest projects by file size, not download counts.
- **crates.io** provider `crates-io`:
  - **`packages/search_crates`** — `/library/apps/crates-io/packages/search_crates.md` [Source](/library/apps/crates-io/packages/search_crates.md)
    - Filters: full-text `query`, `category`, `keyword`, first `letter`, `names`, owner `user_id`/`team_id`; sort relevance/downloads/recent downloads/recent updates/newest/alphabetical; `cursor`, `per_page`.
    - Returns `crates` rows with versions summary, download totals, links, timestamps; plus `filters`, `page`, `per_page`, `total`, `observed_at_ms`, `source_url`.
  - Other capabilities: `get_downloads`, `get_owners`, `get_version`, `list_versions`, `list_reverse_dependencies`, etc. [Source: /library/apps/crates-io/README.md](/library/apps/crates-io/README.md)
- **Pricing/auth/rate:** Not stated in these registry contracts/READMEs.

#### H. News, blogs, release radar
- **Substack newsletter search** — `/library/news/substack-com/newsletters/search.md` [Source](/library/news/substack-com/newsletters/search.md)
  - Inputs: `publication`, `query`, `sort`, `limit`, `offset`, `cursor`. Searches one Substack publication’s archive.
  - Returns `posts` with the same post entries as archive (representative fields include `audience`, `authors`, `comments`, `description`, `free_preview_sent`, `id`, `paywalled`, etc.); query echoed.
  - Access caveats: “Custom domains are limited to the declared publications; paid text remains the anonymous preview.” [Source: /library/news/substack-com/newsletters/search.md](/library/news/substack-com/newsletters/search.md)
- **Releasebot** provider `releasebot-io`:
  - **`news/list_latest_products`** — `/library/software/releasebot-io/news/list_latest_products.md` [Source](/library/software/releasebot-io/news/list_latest_products.md)
    - Monitoring newly tracked or recently updated developer tools/SaaS products. Inputs: `limit`, `offset`; fields `created_at`, `name`, `slug`, `source_url`, `url`, `vendor_name`, `vendor_slug`.
  - **`news/get_vendor_releases`** — `/library/software/releasebot-io/news/get_vendor_releases.md` [Source](/library/software/releasebot-io/news/get_vendor_releases.md)
    - Inputs: `vendor` (examples: `1password`, `anthropic`, `openai`), `limit`. Returns `releases` with `product_name`, `release_date`, `slug`, `source_url`, `summary`, `title`, `version`.
  - **Pricing/auth:** Not stated in contracts.
- **General tech press/blogs:** No dedicated `/library` provider contracts found for TechCrunch/The Verge/Ars Technica/etc. in the `news` provider list; generic Firecrawl search/scrape/crawl tools are direct MCP tools, not `/library/<category>/<provider>/<capability>.md` contracts.

#### I. Web search / scrape and SEO/AI visibility
- **Cloro** provider `cloro`:
  - **`answers/chatgpt`** — `/library/marketing/cloro/answers/chatgpt.md` [Source](/library/marketing/cloro/answers/chatgpt.md)
    - Inputs: `prompt`, `country`, `state`, `legacy`, `disableWebSearch`, `include`. Returns `result` with `text`, `markdown`, `sources` (object[]), `citationPills` (object[]), brand entities; `searchQueries`/`rawResponse` only when requested; fields representative.
    - Related contracts exist for ChatGPT conversation, Gemini, Google AI Mode, Bing AI Mode, Meta AI. [Source: /library/marketing/cloro/README.md](/library/marketing/cloro/README.md)
  - **`search/google`** — `/library/marketing/cloro/search/google.md` [Source](/library/marketing/cloro/search/google.md)
    - Inputs: `query` or `url` (requires one), `gl`, `hl`, `location`, `uule`, `device`, `pages`, `include`.
    - Returns `result` with `organicResults`, `peopleAlsoAsk`, `relatedSearches`, `ads`, `knowledgeGraph`, optional `aioverview`, `shoppingCards`. “A success with an empty organic list is still billed.”
  - **Pricing/rate:** Not stated in Cloro contracts.
- **DataForSEO** provider `dataforseo`:
  - **`serp/google-organic`** — `/library/marketing/dataforseo/serp/google-organic.md` [Source](/library/marketing/dataforseo/serp/google-organic.md)
    - Live Google rank/position for one keyword. Inputs: `keyword`, `location_code` or `location_name`, `language_code` or `language_name`, `depth`, `device`, `os`, `se_domain`, `resolve_goto_urls`.
    - Returns DataForSEO envelope; organic items include `type`, `rank_group`, `rank_absolute`, `page`, `domain`, `title`, `url`, `breadcrumb`, `description`. `ai_overview` element may arrive without markdown/references when Google loads it asynchronously.
    - **Pricing:** 1 credit for default 10 results, 2 for depth 100; a search operator (e.g. `site:`) multiplies price by 5. Contract recommends Firecrawl search for plain web results. [Source: /library/marketing/dataforseo/serp/google-organic.md](/library/marketing/dataforseo/serp/google-organic.md)
  - **`keywords/ideas`** — `/library/marketing/dataforseo/keywords/ideas.md` [Source](/library/marketing/dataforseo/keywords/ideas.md)
    - Keyword ideas in same product categories as up to 200 seed keywords; search volume, CPC, competition. **Pricing:** 6 credits for default 100 ideas, 24 at 700 cap.
  - Other capabilities: `keywords/suggestions`, `search-volume`, `difficulty`, `search-intent`; `domains/competitors`, `overview`, `ranked-keywords`; `backlinks/*`. [Source: /library/marketing/dataforseo/README.md](/library/marketing/dataforseo/README.md)
- **Firecrawl Trends** provider `firecrawl-trends`:
  - **`trends/trending_now`** — `/library/marketing/firecrawl-trends/trends/trending_now.md` [Source](/library/marketing/firecrawl-trends/trends/trending_now.md)
    - Inputs: `geo`, `hours` (4, 24, 48 hours or 7 days). Fields: `active`, `categories`, `ended_at`, `explore_url`, `increase_percent`, `related_queries`, `search_volume`, `started_at`, `term`.
  - **`trends/related_queries`** — `/library/marketing/firecrawl-trends/trends/related_queries.md` [Source](/library/marketing/firecrawl-trends/trends/related_queries.md)
    - Top/rising queries for one term/topic; relative popularity 0–100 (not absolute counts), growth vs prior period; contract warns lists come from other searches, not semantic similarity. Inputs: `keyword`, `geo`, `category`, `property`, `time`.
  - **Pricing:** Not stated in contracts.
- **Generic web search/scrape:** No `/library` contract found for Firecrawl `search`/`scrape`/`crawl`; they exist as top-level Firecrawl MCP tools rather than Alexandria provider capability files.

#### J. Jobs/startups and companies/people enrichment
- **YC launches** — `/library/jobs/ycombinator-com/companies/launches.md` [Source](/library/jobs/ycombinator-com/companies/launches.md)
  - Lists Launch YC posts newest first; inputs `query`, `batch`, `page` (20/page, max 50 pages), `url`; returns `company` object, `created_at`, `id`, `tagline`, `title`, `url`, `votes`.
- **YC job search** — `/library/jobs/ycombinator-com/companies/job_search.md` [Source](/library/jobs/ycombinator-com/companies/job_search.md)
  - Searches public jobs across all YC companies by title words (never company slug); filters `role`, `type`, `remote_allowed`/`remote_only`, `country`, `location`; `page_size` default 10, max 50.
  - **Limit:** scans one job page at a time; per-call cap of 40 job page fetches / 30 s. Fields include `applyUrl`, `companyBatchName`, `company_name`, `company_slug`, `company_url`, `countries`, `createdAt`, `equityRange`, `id`, `lastActive`, etc.
- **Wellfound startups** — `/library/jobs/wellfound-com/jobs/list_startups.md` [Source](/library/jobs/wellfound-com/jobs/list_startups.md)
  - 10 startups/page with `name`, `slug`, `high_concept`, `description`, `company_size`, `website`, `badges`, `markets`, `locations`, `job_count`, `job_counts_by_role`.
  - **Access constraint:** contract states the company profile page itself is not readable (Cloudflare managed challenge), so this is the company-level surface. [Source: /library/jobs/wellfound-com/jobs/list_startups.md](/library/jobs/wellfound-com/jobs/list_startups.md)
- Additional job contracts exist at `/library/jobs/builtin-com/jobs/search.md`, `/library/jobs/remotive-com/jobs/search_jobs.md`, `/library/jobs/himalayas-app/jobs/search_jobs.md` (not inspected in detail).
- **Fiber AI people search** — `/library/social/fiber-ai/people/search.md` [Source](/library/social/fiber-ai/people/search.md)
  - Structured filters: job title, seniority, function, location, skills, education, current companies (domain/LinkedIn), cursor pagination; capped at `pageSize` 100 per call.
  - **Pricing:** 1 Fiber credit per profile found, 1 more when `includeCount` is true; 10 Firecrawl credits per Fiber credit; 100 pageSize ≈ 100 Fiber credits. [Source: /library/social/fiber-ai/people/search.md](/library/social/fiber-ai/people/search.md)
- **Fiber AI company search** — `/library/social/fiber-ai/companies/search.md` [Source](/library/social/fiber-ai/companies/search.md)
  - Filters: industry, headcount, funding, HQ, keywords, domains, LinkedIn slugs; pageSize max 100. 1 Fiber credit per company found, +1 if `includeCount`; 10 Firecrawl credits per Fiber credit.
- **HarvestAPI LinkedIn**:
  - **`people/profile`** — `/library/social/harvestapi/people/profile.md` [Source](/library/social/harvestapi/people/profile.md): input `url`; returns public profile fields (headline, about, experience, education, skills, etc.), `id`, `publicIdentifier`, `linkedinUrl`, `location`, `currentPosition`; no email/phone. **10 Firecrawl credits per call, including a miss.**
  - **`companies/profile`** — `/library/social/harvestapi/companies/profile.md` [Source](/library/social/harvestapi/companies/profile.md): input `url`; description, website, industry, `employeeCount`, `employeeCountRange`, `followerCount`, locations; no phone. **5 Firecrawl credits per call, including a miss.**
  - **`linkedin/search-posts`** — `/library/social/harvestapi/linkedin/search-posts.md` [Source](/library/social/harvestapi/linkedin/search-posts.md): search LinkedIn posts by keywords/author/date etc.; **2 Firecrawl credits per call, including an empty page**; returns `elements` (vendor fields passed through).
  - **Privacy/ToS caveat:** contracts remove contact fields, but LinkedIn is a personal-data source with platform terms not described in the contract; legal/ToS review is required before production use.

#### K. Niche community forum
- Provider `community-n8n-io` has `/library/social/community-n8n-io/forum/search.md`, `list_topics.md`, `recent_posts.md`, `get_topic.md`, `list_categories.md`, `list_tags.md`. [Source: /library/social/community-n8n-io/README.md](/library/social/community-n8n-io/README.md)
- Targeted at n8n’s community forum; not a general Discord/Slack source. Contract not inspected in detail.

### Inferences
- Contracts that explicitly enumerate machine-readable provenance/timestamps (`observed_at_ms`, `source_url`/`sourceUrl`, per-record `created_at`/`created_utc`/`publishedAt`/`published_at`, canonical URLs, Markdown/body) are the best fit for ContextForDev’s “exact claim receipts” and blind-eval fixtures.
- Hacker News, Stack Exchange, dev.to, GitHub releases/issues, npm/crates, Product Hunt, Cloro and DataForSEO give explicit canonical URLs/IDs; use those as receipt anchors rather than rebuilding citations from scraped HTML.
- The cheapest known Reddit route is ScrapeCreators at 1 credit only when charged; Fiber is clearer for structured post+comments but costs 20 credits/call and bills empty results; AnyAPI requires per-subreddit calls and its contract does not state pricing.
- Contracts reviewed rarely include licensing/data-use clauses. Absence of a stated price or rate limit is a verification gap, not evidence of free access.

### Gaps
- Pricing/credit amount and rate limits are not stated in many contracts reviewed (HN, Stack Exchange, dev.to, GitHub repo/issues, Product Hunt, npm/PyPI/crates, Substack, Releasebot, Cloro, Firecrawl Trends). Need billing-page or live receipt verification before budgeting.
- No contract reviewed states content licensing/redistribution terms for HN, Reddit, Stack Exchange, dev.to, Product Hunt, LinkedIn, or web results; must inspect upstream terms.
- The actual live behavior/output fields of `anyapi/reddit/subreddit-search` are only described as a generic envelope; provider example response was not inspected.
- Firecrawl generic search/scrape/crawl pricing/limits were not available as a `/library` contract; only direct tool presence was observed.
- Fiber AI GitHub contracts and additional job/board contracts were listed but not inspected in depth.

## Key Question 2: How can the most promising contracts help ContextForDev specifically, and how should they be prioritized?

### Takeaway
Prioritize Hacker News + Reddit + Stack Exchange/Stack Overflow + dev.to for the core conversation queue, with GitHub repos/issues/releases for tool context and release signals. Add Product Hunt/YC launches, package registries, Releasebot/Substack and YC/Wellfound jobs as enrichment/watchlist signals; use Cloro/DataForSEO/Firecrawl Trends for positioning and eval gold sets; treat Fiber/HarvestAPI people/company enrichment as a gated, higher-cost P2 layer after a conversation is already relevant. A single `source_url + observed_at_ms + body/Markdown + canonical ID` receipt schema can span these providers without autonomous posting.

### Cited Findings

#### Priority 0 — core conversation queue and receipts
- **Hacker News** (`news-ycombinator-com`): `posts/search` for keyword/author/date discovery, `posts/get_comments` for whole-thread context, `posts/get_item` for freshest score/dead/deleted flags, `posts/hiring_jobs` for monthly job-thread signals. [Source: /library/news/news-ycombinator-com/posts/search.md](/library/news/news-ycombinator-com/posts/search.md), [get_comments.md](/library/news/news-ycombinator-com/posts/get_comments.md), [get_item.md](/library/news/news-ycombinator-com/posts/get_item.md), [hiring_jobs.md](/library/news/news-ycombinator-com/posts/hiring_jobs.md)
  - Why ContextForDev: official HN APIs with canonical `hn_url`, timestamps (`created_at`, `updated_at`, `observed_at_ms`), points/comments/parent/story linkage. Good fit for developer/AI-tool founders and exact thread receipts.
  - Tradeoff: Algolia 1000-hit cap; `hits` fields are not fully flattened in contract (use example/get_item); price unstated.
- **Reddit**:
  - ScrapeCreators `reddit/search-posts` (posts **or comments**, 1 credit when charged) + `reddit/post-comments` (1 credit when charged; fields include `created_utc`, `created_at_iso`, `parent_id`, `body`, `score`, `url`) is the best cost-known primary for broad Reddit discovery and receipts. [Source: /library/social/scrapecreators/reddit/search-posts.md](/library/social/scrapecreators/reddit/search-posts.md), [post-comments.md](/library/social/scrapecreators/reddit/post-comments.md)
  - Fiber AI `reddit/search` + `reddit/post-comments` gives a cleaner structured shape (`output.posts`, `bodyText`, `publishedAt`, `permalink`; comments with `parentCommentId`, `replyCount`) at 20 Firecrawl credits/call and bills empty results; use when structure/coverage justifies cost. [Source: /library/social/fiber-ai/reddit/search.md](/library/social/fiber-ai/reddit/search.md), [post-comments.md](/library/social/fiber-ai/reddit/post-comments.md)
  - AnyAPI `reddit/subreddit-search` fits curated subreddit watchlists, not global keyword discovery; summary/fields/jq trimming does not change price. [Source: /library/social/anyapi/reddit/subreddit-search.md](/library/social/anyapi/reddit/subreddit-search.md)
  - Why ContextForDev: Reddit is where founders/developers voice tool complaints and alternatives; comments give reply context and exact receipts. Tradeoff: query semantics are Reddit’s own (stemming, body/subreddit matches, no exact phrases in ScrapeCreators); verify match against actual post text.
- **Stack Overflow / Stack Exchange**:
  - `questions/search` with `site=stackoverflow` (or `sites.md` to resolve site params) and `question`/`answers`/`accepted_answers` for accepted solutions. [Source: /library/social/stackexchange-com/questions/search.md](/library/social/stackexchange-com/questions/search.md), [README.md](/library/social/stackexchange-com/README.md)
  - Why ContextForDev: high-intent technical questions, accepted answers, body scores, tags, quota; good for “question asks for tool/approach” and claim receipts. Tradeoff: Q&A not live conversation; Quora excluded.
- **dev.to**:
  - `list_articles` by tag/org plus `get_article` (full Markdown body) and `get_comments` (threaded discussion). [Source: /library/community/dev-to/articles/list_articles.md](/library/community/dev-to/articles/list_articles.md), [get_article.md](/library/community/dev-to/articles/get_article.md), [get_comments.md](/library/community/dev-to/articles/get_comments.md)
  - Why ContextForDev: keyless public Forem API; author Markdown + canonical URL + edit time + reactions; good for dev-tool launch posts, tutorials, and author context. Tradeoff: no body in list results; must hydrate with `get_article`/`get_comments`.

#### Priority 1 — tool/project context, release radar, launches
- **GitHub repos/issues** (`github-com`): `search_repos` for watchlists and competitor/tool discovery, `repo` for metadata, `issues` for per-repo bug/feature discussions, `releases`/`latest_release` and `search_users` for maintainers. [Source: /library/software/github-com/repositories/search_repos.md](/library/software/github-com/repositories/search_repos.md), [issues.md](/library/software/github-com/repositories/issues.md), [search_users.md](/library/software/github-com/repositories/search_users.md), [README.md](/library/software/github-com/README.md)
  - Why ContextForDev: enriches a conversation about a tool with repo stars/forks, issue state/body, release history, maintainers; watchlists can trigger on issues/releases. Tradeoff: no global issue search; keyless search 10/min/IP; no contact emails due GitHub AUP.
- **GitHub release dataset** (`firecrawl-github-releases/releases/list`): permissive OSS release feed with `publishedAt`, `sourceUrl`, `license`, `markdown`, `text`; only returned records billed. [Source: /library/developer/firecrawl-github-releases/releases/list.md](/library/developer/firecrawl-github-releases/releases/list.md)
  - Why ContextForDev: release notes are strong trend triggers and eval fixtures (“new version changed X”); license field enables source filtering. Tradeoff: only permissive OSS licenses, date range max 366 days without repo.
- **Product Hunt** (`search_products`, `get_leaderboard`): upcoming launches and top launches with upvotes/comments/makers/topics. [Source: /library/apps/producthunt-com/products/search_products.md](/library/apps/producthunt-com/products/search_products.md), [get_leaderboard.md](/library/apps/producthunt-com/products/get_leaderboard.md)
  - Why ContextForDev: competitive intel and “tool just launched” context; maker/topic enrichment. Tradeoff: contracts expose launch metadata/counts, not comment bodies.
- **YC launches and jobs** (`ycombinator-com/companies/launches`, `job_search`) and **Wellfound startups** (`list_startups`): startup launch posts, company batches, job-role signals. [Source: /library/jobs/ycombinator-com/companies/launches.md](/library/jobs/ycombinator-com/companies/launches.md), [job_search.md](/library/jobs/ycombinator-com/companies/job_search.md), [list_startups.md](/library/jobs/wellfound-com/jobs/list_startups.md)
  - Why ContextForDev: account watchlists, “startup just launched/hiring for X” triggers, founder/tool enrichment. Tradeoff: job search scans up to 40 pages/30 s per call; Wellfound company pages hit Cloudflare challenge; not conversation sources.
- **Package registries**:
  - npm `search_packages` + `get_downloads` for package discovery/popularity/momentum and maintainers; crates `search_crates` for Rust tool discovery; PyPI `recent_releases` for fixed-window release monitoring. [Source: /library/apps/npmjs-com/packages/search_packages.md](/library/apps/npmjs-com/packages/search_packages.md), [get_downloads.md](/library/apps/npmjs-com/packages/get_downloads.md), [search_crates.md](/library/apps/crates-io/packages/search_crates.md), [recent_releases.md](/library/apps/pypi-org/packages/recent_releases.md)
  - Why ContextForDev: verify a tool actually exists, measure adoption trend, detect releases; useful ranking/enrichment signals and eval fixture sources. Tradeoff: PyPI lacks keyword search and recent-release history; registry fields are not conversation receipts.
- **Releasebot and Substack**:
  - `releasebot-io/news/list_latest_products` + `get_vendor_releases` for vendor release notes; `substack-com/newsletters/search` for declared dev newsletters. [Source: /library/software/releasebot-io/news/list_latest_products.md](/library/software/releasebot-io/news/list_latest_products.md), [get_vendor_releases.md](/library/software/releasebot-io/news/get_vendor_releases.md), [search.md](/library/news/substack-com/newsletters/search.md)
  - Why ContextForDev: trend detection and “what changed in dev tooling” context; newsletter posts can supply quotable claims. Tradeoff: Substack limited to declared publications and paywalled text is preview only; Releasebot limited to tracked vendors.

#### Priority 2 — enrichment and growth/intel (use selectively)
- **Fiber AI people/companies search** and **HarvestAPI LinkedIn profiles/search-posts**: rich profile/company enrichment (skills, seniority, headcount, funding, job changes, posts). [Source: /library/social/fiber-ai/people/search.md](/library/social/fiber-ai/people/search.md), [companies/search.md](/library/social/fiber-ai/companies/search.md), [harvestapi/people/profile.md](/library/social/harvestapi/people/profile.md), [companies/profile.md](/library/social/harvestapi/companies/profile.md), [linkedin/search-posts.md](/library/social/harvestapi/linkedin/search-posts.md)
  - Why ContextForDev: identify the author/company behind a thread, account-fit scoring, competitive intel. Tradeoff: high credit cost (Fiber 1 credit per found profile/company × 10 Firecrawl credits; HarvestAPI 10/5 credits per profile/company including misses, 2 credits per LinkedIn post search), no email/phone returned, LinkedIn ToS/privacy risk. Gate behind already-relevant conversations.
- **Cloro AI answers + Google search** (`marketing/cloro/answers/chatgpt`, `search/google`): ChatGPT/Gemini/AI Mode citations and brand entities; Google organic/People Also Ask/AI Overview. [Source: /library/marketing/cloro/answers/chatgpt.md](/library/marketing/cloro/answers/chatgpt.md), [search/google.md](/library/marketing/cloro/search/google.md)
  - Why ContextForDev: evaluate whether ContextForDev or competitors are cited in AI answers; generate eval prompt sets and “AI visibility” reports; find People Also Ask queries to seed watchlists. Tradeoff: answer fields are representative, price unstated, Cloro bills empty organic Google results.
- **DataForSEO** (`serp/google-organic`, `keywords/ideas`): explicit rank/SERP features and keyword ideas with concrete credit pricing (1/2 credits per SERP depth; 6/24 credits per keyword ideas batch). [Source: /library/marketing/dataforseo/serp/google-organic.md](/library/marketing/dataforseo/serp/google-organic.md), [keywords/ideas.md](/library/marketing/dataforseo/keywords/ideas.md)
  - Why ContextForDev: rank tracking and keyword expansion for pages/watchlists; explicit cost makes budgeting easier. Tradeoff: operator queries 5× price; SERP tracking is not conversation discovery; recommended to use Firecrawl search for plain results.
- **Firecrawl Trends** (`trends/trending_now`, `related_queries`): country-level surging searches and related/rising queries. [Source: /library/marketing/firecrawl-trends/trends/trending_now.md](/library/marketing/firecrawl-trends/trends/trending_now.md), [related_queries.md](/library/marketing/firecrawl-trends/trends/related_queries.md)
  - Why ContextForDev: trend detection and topic seeding for weekly “what developers are searching” briefs. Tradeoff: Google Trends relative indices/samples; related queries are co-search, not semantic; price unstated.
- **Generic Firecrawl search/scrape/crawl**: needed for blogs/company sites/community pages lacking deterministic contracts; store canonical URL, observed timestamp, raw content hash. Tradeoff: scraping fragility, robots/ToS/permitted-source checks, no `/library` contract/pricing details in this research.

#### Cross-cutting product fit
- **Watchlists/source discovery:** combine HN search/hiring threads, Reddit search, Stack Exchange tags, dev.to tags/orgs, GitHub repos, Product Hunt/YC launches, npm/crates search, Releasebot vendors.
- **Enrichment of threads/authors/tools:** use GitHub repo/user metadata, Product Hunt product metadata, package metadata, YC/Wellfound company metadata; reserve Fiber/HarvestAPI for high-value accounts.
- **Exact claim receipts:** all core sources return canonical URL/source URL plus observed timestamps and body/Markdown (HN `hn_url`/`text`/`created_at`; Reddit `permalink`/`url`/`body`/`created_utc`; Stack Exchange `question_id`/`source_url`/body; dev.to `canonical_url`/`content`; GitHub `html_url`/body/release `sourceUrl`; product/registry `source_url`). Persist the exact retrieved text and timestamp/hash in Neon for audit and rollback.
- **Honest “no reply needed”:** use HN `min_comments`/scores, Stack Exchange `accepted`, Reddit sort/timestamps, Product Hunt ranks only as ranking features; never treat them as proof a reply is needed. Log a no-reply recommendation with retrieval evidence.
- **Learning loop / blind eval / fixture generation:** freeze `observed_at_ms` snapshots from HN get_comments, Stack Exchange accepted answers, dev.to article+comments, Reddit post-comments, GitHub issues/releases, Product Hunt leaderboards. Use them as gold/correction sets and regression tests for scoped rules; replay offline without live calls.
- **No autonomous posting:** these are read-only discovery/enrichment contracts; posting remains human-approved outside these capabilities.

### Inferences
- The best moat is not raw access to public HN/Reddit (commodity), but normalized receipts + per-workspace approved exemplars/corrections + versioned rules and blind eval using these frozen sources.
- GitHub release/issue data, package metadata and Product Hunt/YC launches are better as **context and trigger signals** than as primary conversation feeds; they add credibility and “why now” without inflating reply queue noise.
- AI-visibility contracts (Cloro, DataForSEO) serve the product’s own growth/eval and competitive intel more than day-to-day conversation selection; keep them in a separate budget/job path from core ingestion.

### Gaps
- No contract evidence on actual retrieval latency, freshness guarantees (except HN APIs and PyPI fixed feeds), or upstream source rate limits beyond quoted limits; verify in staging.
- No contract states how often Reddit/GitHub/Product Hunt cache data or whether historical backfill is available; do not assume full-history search.
- No contract reviewed covers Firecrawl search/scrape/crawl credit cost or permitted-source policy.

## Key Question 3: What sources/signals are gaps that ContextForDev must build or source elsewhere?

### Takeaway
Key gaps are community chat platforms (Discord/Slack), long-tail developer forums/blogs and tech press, global GitHub issue/PR/discussion discovery, PyPI keyword discovery, and transparent source licensing/pricing. These need direct APIs or curated scraping with explicit permission, plus a generic web-search/scrape lane; Alexandria can still supply the surrounding conversation, launch, release and enrichment signals.

### Cited Findings
- **Discord/Slack community conversations:** No `/library` conversation provider found for Discord or Slack. A grep of `/library/community` and `/library/social` for `discord|slack` returned only influencer-enrichment/creator-search files, not message/community contracts. [Source: /library/social/README.md](/library/social/README.md), [community search evidence: no Discord/Slack capability detected]
- **Indie Hackers / Lobsters:** No matches for `indie hackers` or `lobsters` in `/library/community`, `/library/social`, or `/library/news` during grep. [Source: no matching library capability detected]
- **Tech press / general blogs / news:** `/library/news` has 117 provider folders, but dedicated providers for major tech press (e.g. TechCrunch/The Verge/Ars Technica) were not found in the provider list; Substack search is per-publication and paywall-limited; Releasebot is vendor-release specific. [Source: /library/news/substack-com/newsletters/search.md](/library/news/substack-com/newsletters/search.md), [Source: /library/software/releasebot-io/news/get_vendor_releases.md](/library/software/releasebot-io/news/get_vendor_releases.md)
- **Global GitHub issue/discussion search:** `github-com` exposes per-repo `issues` and `issue_counts`, `search_repos`, `search_users`, and releases, but no global issue/discussion search contract was found. [Source: /library/software/github-com/README.md](/library/software/github-com/README.md), [issues.md](/library/software/github-com/repositories/issues.md)
- **PyPI discovery:** PyPI contracts cover known project/release/feed/provenance/stats/user projects, but no keyword search capability; recent release feeds have fixed windows and “no history beyond the feed.” [Source: /library/apps/pypi-org/README.md](/library/apps/pypi-org/README.md), [recent_releases.md](/library/apps/pypi-org/packages/recent_releases.md)
- **Quora:** Explicitly not covered by Stack Exchange provider README. [Source: /library/social/stackexchange-com/README.md](/library/social/stackexchange-com/README.md)
- **Product Hunt comments:** Provider capabilities expose product search/details/leaderboard/category products, but not comment bodies in the listed capability set. [Source: /library/apps/producthunt-com/README.md](/library/apps/producthunt-com/README.md)
- **Generic web search/scrape:** No `/library` contract for Firecrawl search/scrape/crawl was found; direct Firecrawl MCP tools are the available fallback for general pages. [Source: no matching library capability detected]
- **Licensing/pricing transparency:** Contracts routinely omit content licensing, redistribution rights, credit amounts, and rate limits; upstream terms and Firecrawl billing must be checked. [Source: reviewed contracts above, e.g. /library/news/news-ycombinator-com/posts/search.md](/library/news/news-ycombinator-com/posts/search.md), [Source: /library/community/dev-to/articles/list_articles.md](/library/community/dev-to/articles/list_articles.md)

### Inferences
- Build a **permitted-source registry** in ContextForDev (source, contract/provider, upstream URL, auth/consent basis, license/ToS note, robots/permission status, retention rule) before adding any non-Alexandria scraper.
- For Discord/Slack, require workspace/admin consent and official bot/API integrations with explicit scopes; do not bulk-scrape private communities. For public forums without contracts (Indie Hackers, Lobsters, blogs), use RSS/APIs where available and Firecrawl scrape only for permitted pages, recording raw receipt + timestamp + hash.
- For global GitHub issue/discussion discovery, either build a curated repo watchlist using `github-com/repositories/issues` + releases or add a separate GitHub Search API/scrape lane; do not assume Alexandria has a global issue firehose.
- For PyPI, supplement `recent_releases` with the official PyPI JSON/XML-RPC search or curated package watchlists; crates.io/npm already have search contracts.
- For Product Hunt comment receipts, use the linked product website/community, or treat Product Hunt only as launch signal, not conversation source.

### Gaps
- No verified license/ToS data for any provider in this pass; legal review required before production storage/display/LLM processing.
- No live calls were executed against `alexandria_library_read`, so actual credit receipts, latencies, field completeness, and sample outputs beyond recorded examples are unverified (research relied on library contracts/READMEs and one recorded HN example; no credits spent).
- No investigation of Bluesky/Mastodon/X contracts beyond seeing ScrapeCreators folders; not assessed here.
