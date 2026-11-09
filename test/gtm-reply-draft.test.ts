import { describe, expect, it } from "vitest";
import {
  REPLY_POLICY,
  REPLY_DRAFTING_GUIDANCE,
  validateReplyDraft,
  type ReplyDraftCandidate,
} from "@/lib/gtm/reply-draft";

const base: ReplyDraftCandidate = {
  url: "https://news.ycombinator.com/item?id=1",
  reply: "Start by measuring p95 from the client, not just the origin. If you control the Worker, log the request phase timings separately so you can tell network delay from compute.",
  citations: ["kb:docs/observability/latency"],
};

describe("gtm reply-draft policy", () => {
  it("declares expert-first, human-in-the-loop policy", () => {
    expect(REPLY_POLICY.replyMode).toBe("expert-first");
    expect(REPLY_POLICY.autoPost).toBe(false);
    expect(REPLY_POLICY.requiresHumanApproval).toBe(true);
    expect(REPLY_POLICY.requiresCitations).toBe(true);
    expect(REPLY_POLICY.promotionalLinks).toBe("only-when-explicitly-requested");
  });

  it("accepts a grounded, non-promotional draft", () => {
    const result = validateReplyDraft(base);
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("rejects drafts without citations", () => {
    const result = validateReplyDraft({ ...base, citations: [] });
    expect(result.ok).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({ code: "missing-citations" }));
  });

  it("rejects drafts with links when no link was requested", () => {
    const result = validateReplyDraft({
      ...base,
      reply: `${base.reply} Check out https://example.com/product`,
      linkRequested: false,
    });
    expect(result.ok).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({ code: "unsolicited-link" }));
  });

  it("allows links when the asker explicitly requested one", () => {
    const result = validateReplyDraft({
      ...base,
      reply: `${base.reply} Docs: https://developers.cloudflare.com/workers/`,
      linkRequested: true,
    });
    expect(result.ok).toBe(true);
  });

  it("treats empty/whitespace replies as invalid", () => {
    const result = validateReplyDraft({ ...base, reply: "   " });
    expect(result.ok).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({ code: "empty-reply" }));
  });

  it("includes policy guidance for drafting agents", () => {
    expect(REPLY_DRAFTING_GUIDANCE).toMatch(/expert/i);
    expect(REPLY_DRAFTING_GUIDANCE).toMatch(/cit/i);
    expect(REPLY_DRAFTING_GUIDANCE).toMatch(/never post/i);
    expect(REPLY_DRAFTING_GUIDANCE).toMatch(/link/i);
  });
});
