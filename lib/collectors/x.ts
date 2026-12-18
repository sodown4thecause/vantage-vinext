import { assertRealProvider } from "@/lib/collectors/provenance";
import type { CollectedConversation, Collector, CollectorContext, CollectorDeps, CollectorResult } from "@/lib/collectors/types";
import { fetchXPostsWithMeta } from "@/lib/x/client";

/**
 * `x` collector (issue #10): scavio primary, scrape-creators fallback seam,
 * fixture only with explicit demo opt-in (fail-closed in production via
 * `assertRealProvider`). Incremental `next_cursor` cursors keep frequent
 * scanning cheap; the daily-budget gate slots in via `deps.gate`.
 */
export const xCollector: Collector = {
  name: "x",
  async run(ctx: CollectorContext, deps: CollectorDeps = {}): Promise<CollectorResult> {
    const query = typeof ctx.config.query === "string" ? ctx.config.query : undefined;
    const limit = Number(ctx.config.limit ?? 20);
    const searchTypeRaw = typeof ctx.config.searchType === "string" ? ctx.config.searchType : undefined;
    const searchType = searchTypeRaw === "Top" || searchTypeRaw === "Latest" || searchTypeRaw === "People"
      || searchTypeRaw === "Photos" || searchTypeRaw === "Videos" ? searchTypeRaw : undefined;
    const { posts, meta, cursor } = await fetchXPostsWithMeta({
      ctx: { workspaceId: ctx.workspaceId, sourceKey: "x" },
      ...(query !== undefined ? { query } : {}),
      limit,
      ...(ctx.cursor != null ? { cursor: ctx.cursor } : {}),
      ...(searchType ? { searchType } : {}),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      ...(deps.gate ? { gate: deps.gate } : {}),
      ...(deps.env ? { env: deps.env } : {}),
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });
    const env = deps.env ?? process.env;
    assertRealProvider(meta, "x", env);
    const conversations: CollectedConversation[] = posts.map(post => ({
      url: post.url,
      title: post.text.slice(0, 120),
      text: post.author ? `@${post.author.replace(/^@/, "")}\n\n${post.text}` : post.text,
      ...(post.author ? { author: post.author } : {}),
      postedAt: post.createdAt,
      metrics: { likes: post.likeCount, reposts: post.repostCount, replies: post.replyCount },
      provenance: { provider: meta.provider, sourceType: "x",
        mocked: meta.provider === "fixture",
        ...(query !== undefined ? { query } : {}),
        ...(meta.significanceModel ? { significanceModel: meta.significanceModel } : {}) },
    }));
    return { conversations, nextState: { cursor } };
  },
};
