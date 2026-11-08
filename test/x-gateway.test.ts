import { describe, expect, it, vi } from "vitest";
import type { XPost } from "@/lib/x/client";
import { analyzeXPostSignificance } from "@/lib/x/gateway";

const post: XPost = { id: "123", text: "Looking for Brandwatch alternatives", url: "https://x.com/builder/status/123",
  author: "builder", createdAt: "2026-10-06T12:00:00.000Z", likeCount: 5, repostCount: 2, replyCount: 1 };

function gatewayFetch(modelAnswer: unknown, init?: { usage?: { input_tokens: number; output_tokens: number } }) {
  const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({
    status: "completed",
    usage: init?.usage ?? { input_tokens: 100, output_tokens: 50 },
    output: [{ content: [{ type: "output_text", text: JSON.stringify(modelAnswer) }] }],
  }), { status: 200 }));
  return fetchImpl;
}

const ENV = { AI_GATEWAY_API_KEY: "gk_test" };

describe("analyzeXPostSignificance", () => {
  it("attaches model opinions to literal retrieved posts, never new sources", async () => {
    const fetchImpl = gatewayFetch({ posts: [{ url: post.url, score: 0.8, reason: " buying intent " }] });
    const result = await analyzeXPostSignificance([post], { env: ENV, fetchImpl });
    expect(result.model).toBe("spacexai/grok-4.7");
    expect(result.posts[0]?.significance).toEqual({ score: 0.8, reason: "buying intent" });
    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    expect(body.store).toBe(false);
    expect(body.model).toBe("spacexai/grok-4.7");
  });

  it("rejects unknown URLs, duplicate rows and out-of-range scores", async () => {
    const unknown = gatewayFetch({ posts: [{ url: "https://x.com/evil/status/1", score: 0.5, reason: "x" }] });
    await expect(analyzeXPostSignificance([post], { env: ENV, fetchImpl: unknown }))
      .rejects.toThrow("Invalid Gateway significance source or score");
    const badScore = gatewayFetch({ posts: [{ url: post.url, score: 1.5, reason: "x" }] });
    await expect(analyzeXPostSignificance([post], { env: ENV, fetchImpl: badScore }))
      .rejects.toThrow("Invalid Gateway significance source or score");
    const duplicate = gatewayFetch({ posts: [
      { url: post.url, score: 0.5, reason: "x" }, { url: post.url, score: 0.6, reason: "y" },
    ] });
    await expect(analyzeXPostSignificance([post], { env: ENV, fetchImpl: duplicate }))
      .rejects.toThrow("Invalid Gateway significance source or score");
  });

  it("abstains cleanly on empty model answers and short-circuits empty input", async () => {
    const fetchImpl = gatewayFetch({ posts: [] });
    const result = await analyzeXPostSignificance([post], { env: ENV, fetchImpl });
    expect(result.posts[0]?.significance).toBeUndefined();
    const unused = gatewayFetch({});
    expect(await analyzeXPostSignificance([], { env: ENV, fetchImpl: unused })).toEqual({ posts: [], model: "spacexai/grok-4.7" });
    expect(unused).not.toHaveBeenCalled();
  });

  it("keeps model + access + size guards", async () => {
    const fetchImpl = gatewayFetch({ posts: [] });
    await expect(analyzeXPostSignificance([post], { env: { ...ENV, X_GATEWAY_MODEL: "unverified/model" }, fetchImpl }))
      .rejects.toThrow("Gateway X model is not verified");
    await expect(analyzeXPostSignificance([post], { env: {}, fetchImpl }))
      .rejects.toThrow("Gateway access pending");
    await expect(analyzeXPostSignificance(Array.from({ length: 51 }, () => post), { env: ENV, fetchImpl }))
      .rejects.toThrow(RangeError);
  });
});
