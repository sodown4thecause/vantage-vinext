import { assertRealProvider } from "@/lib/collectors/provenance";
import type {
  CollectedConversation,
  Collector,
  CollectorContext,
  CollectorDeps,
  CollectorResult,
} from "@/lib/collectors/types";

/**
 * `fixture-watchlist` collector (issue #85): the zero-cost executable path for
 * a scan. It returns a fixed, realistic set of forum threads so the queue
 * pipeline (canonicalise → dedupe → window → score → cap) can be exercised end
 * to end without a provider call, a budget reservation or a network hop.
 *
 * All data is explicitly `provider: "fixture"`, `mocked: true`, and the same
 * provenance policy as the live collectors applies: production rejects it
 * unless `ALLOW_FIXTURES=true`. Selecting this source is a development and
 * test decision, never a production default (see lib/jobs/watchlist.ts).
 *
 * Dates are absolute so runs are deterministic; the fixture spans every window
 * the queue planner must classify — live, archival, stale, unknown — plus a
 * duplicate permalink for the same thread.
 */

export const WATCHLIST_FIXTURE_PROVIDER = "fixture";

const posted = (iso: string) => iso;

export const WATCHLIST_FIXTURE: readonly CollectedConversation[] = [
  {
    // Live, help intent, on-topic: the kind of thread the queue exists for.
    url: "https://www.reddit.com/r/DevToolTalk/comments/q8v2k1/best_gtm_tool_for_a_solo_dev/?utm_source=share&utm_medium=web",
    title: "Best GTM tool for a solo dev? Looking for recommendations",
    text:
      "I ship small dev tools on my own and spend way too long on go-to-market. Currently using 3 spreadsheets and a Notion doc. Looking for something that finds people asking for tools like mine and drafts a grounded reply. Budget is about $40/month. Anyone tried the SEO-first tools vs the agent ones?",
    author: "solo_builder",
    postedAt: posted("2026-11-28T09:12:00.000Z"),
    metrics: { likes: 24, replies: 11 },
    provenance: { provider: WATCHLIST_FIXTURE_PROVIDER, sourceType: "web_search", mocked: true, packageId: "dev-forums" },
  },
  {
    // Same thread, different permalink shape: must collapse to one queue item.
    url: "https://old.reddit.com/r/DevToolTalk/comments/q8v2k1/another_slug?context=3&utm_source=fixture",
    title: "Best GTM tool for a solo dev? Looking for recommendations",
    text: "duplicate permalink of the same thread",
    author: "solo_builder",
    postedAt: posted("2026-11-28T09:12:00.000Z"),
    provenance: { provider: WATCHLIST_FIXTURE_PROVIDER, sourceType: "web_search", mocked: true, packageId: "dev-forums" },
  },
  {
    // Live, comparison intent, technical evidence.
    url: "https://github.com/vercel/next.js/discussions/71234",
    title: "How do you decide which dev tools are worth paying for?",
    text:
      "We run `pnpm build` about 40 times a day and our bill went from $12 to $180/month in one quarter. How to compare usage-based pricing across 4 vendors without a spreadsheet? I have the invoices but no idea what is normal.",
    author: "devops_mina",
    postedAt: posted("2026-11-27T20:40:00.000Z"),
    metrics: { likes: 8, replies: 4 },
    provenance: { provider: WATCHLIST_FIXTURE_PROVIDER, sourceType: "web_search", mocked: true, packageId: "dev-forums" },
  },
  {
    // Archival: outside the live window, inside the archival window.
    url: "https://news.ycombinator.com/item?id=42100911",
    title: "Ask HN: alternatives to the usual SEO tooling for dev tools?",
    text:
      "Looking for recommendations. Everything I try is priced for agencies. What do you use for keyword gaps and AI visibility?",
    author: "hn_reader",
    postedAt: posted("2026-11-10T12:00:00.000Z"),
    metrics: { likes: 41, replies: 19 },
    provenance: { provider: WATCHLIST_FIXTURE_PROVIDER, sourceType: "web_search", mocked: true, packageId: "dev-forums" },
  },
  {
    // Stale: past the archival window, must be isolated rather than queued.
    url: "https://www.reddit.com/r/webdev/comments/p1a2b3/tool_recommendations_2025/",
    title: "Tool recommendations (2025 thread)",
    text: "Looking for recommendations on SEO tools. Old thread, kept for reference.",
    author: "archivist",
    postedAt: posted("2026-08-01T08:00:00.000Z"),
    metrics: { likes: 3, replies: 2 },
    provenance: { provider: WATCHLIST_FIXTURE_PROVIDER, sourceType: "web_search", mocked: true, packageId: "dev-forums" },
  },
  {
    // Unknown timestamp: the index could not supply a posted date.
    url: "https://stackoverflow.com/questions/9900011/which-gtm-metrics-matter",
    title: "Which GTM metrics actually matter for a two-person team?",
    text: "Question about go-to-market metrics and whether paid tools are worth it at our size.",
    author: "metrics_question",
    provenance: { provider: WATCHLIST_FIXTURE_PROVIDER, sourceType: "web_search", mocked: true, packageId: "dev-forums" },
  },
];

export const fixtureWatchlistCollector: Collector = {
  name: "fixture-watchlist",
  async run(ctx: CollectorContext, deps: CollectorDeps = {}): Promise<CollectorResult> {
    ctx.signal?.throwIfAborted();
    const env = deps.env ?? process.env;
    assertRealProvider({ provider: WATCHLIST_FIXTURE_PROVIDER }, "fixture-watchlist", env);
    const limit = Math.min(
      WATCHLIST_FIXTURE.length,
      Math.max(1, Math.floor(Number(ctx.config.limit) || 10)),
    );
    return {
      conversations: WATCHLIST_FIXTURE.slice(0, limit).map((conversation) => ({
        ...conversation,
        provenance: { ...conversation.provenance, provider: WATCHLIST_FIXTURE_PROVIDER, mocked: true },
      })),
      nextState: { cursor: null },
    };
  },
};
