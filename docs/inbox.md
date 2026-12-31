# Unified inbox

`/workspace/inbox` lists every thread any scan picked for a workspace. It reads
the existing `threads`, `scan_picks` and `thread_decisions` tables. There is no
new table or column.

## What it shows

- Newest first (post date) or best first (latest pick score), 30 per page, with
  keyset pagination.
- Filters: platform, and status New, Answering (Use or own reply), Skipped
  (Skip or "Good, not for me") or All. Chip counts follow the status tab.
- "Why this one": the latest pick's rank, score and reason. The shadow gate's
  verdict is never selected.
- Keys: j next, k previous, Enter open, u back.
- Decisions use `POST /api/workspace/threads`. One save at a time. A failed save
  is undone on screen.

Nothing posts, sends or messages. The only actions on a reply are "Save reply",
"Copy reply" and "Open original".

## Post cards

The server builds one spec per thread (`lib/inbox/spec.ts`). The catalog in
`lib/ui/post-catalog.ts` is separate from `workspaceCatalog`, so the chat model
cannot emit a post card. Use `parsePostSpec`, not `postCatalog.validate`:
json-render does not check props when a catalog has more than one component.

A card shows only what is stored or readable from the URL. No likes, comment
counts, votes, ticks, clock times or issue state. Authors are not stored, so the
avatar is blank. A name appears only if it is part of the URL.

The platform comes from the whole host name (`lib/inbox/platform.ts`), and the
database query uses the same patterns.

"Excerpt" appears when the stored text was cut at 500 characters, ends in an
ellipsis or is a search snippet. "Sample" marks mocked rows.

## Collection

Live scans for the Client Zero workspace now run the Firecrawl forum sweep after
Reddit and X, when `FIRECRAWL_CREDIT_USD` is set with `TREG_TOKEN` or `FIRECRAWL_API_KEY`.
It searches `dev-forums` (Hacker News, Stack Overflow, GitHub, dev.to) and
`linkedin-posts`.

- Cost: 4 credits per topic per scan, at most 20 (5 topics). Every search is
  reserved against the daily cap first.
- Search results only: title and snippet. No result page is fetched. The
  Crawl4AI collector refuses LinkedIn URLs.
- Only post pages are kept: GitHub issues, discussions and pull requests,
  LinkedIn posts and articles, dev.to articles.
- Author names are removed from LinkedIn titles. A snippet can still contain one.
- A result with no post date is isolated as `unknown_timestamp`, like any other
  undated result. It does not reach the inbox. No date is guessed.

## Known limits

- Stored Reddit links have no subreddit (`/comments/<id>/`), so those cards say
  "Reddit".
- `lib/threads/shadow.ts` and `lib/threads/store.ts` still treat any host that
  is not Hacker News or Reddit as X when choosing gate thresholds.

## In the chat

"Ask Vantage about this" opens the chat with the thread's link in the composer;
nothing is sent until the user sends it. The `inbox_threads` tool reads the best
undecided threads from the last 7 days, or one thread by link, and the chat shows
them with the same post cards. For Hacker News it tells the model not to write
reply text.
