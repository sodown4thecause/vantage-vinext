/**
 * Slice 2 vocabulary alignment + k=1..2 contrast retrieval
 * (docs/thewayforward.md, PR #118).
 *
 * Policy pins:
 * - founder skip feedback uses the SAME closed enum the gate emits (1:1);
 * - the reason routes the example: one-tap skip -> gate, edit-diff with
 *   reason -> brief, unexplained deletion / missing reason -> unlabeled
 *   (null) and NEVER saved for training;
 * - retrieval is mechanically compact: k <= 2, eligible TRAIN-split only,
 *   thread similarity (community/topic/token overlap), holdout never leaks.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SKIP_REASONS } from "@/lib/gate/abstention-gate";
import {
  routeFounderFeedback,
  type FounderFeedback,
} from "@/lib/exemplars/types";

describe("routeFounderFeedback — the reason routes the example", () => {
  it.each([...SKIP_REASONS])("one-tap skip %s routes to 'gate'", (skipReason) => {
    expect(routeFounderFeedback({ kind: "skip", skipReason })).toBe("gate");
  });

  it("edit-diff with a reason routes to 'brief'", () => {
    expect(
      routeFounderFeedback({
        kind: "edit",
        diff: "- point them to the migration guide\n+ point them to the rollback section",
        reason: "I've never used that SDK — lead with the documented workaround.",
      }),
    ).toBe("brief");
  });

  it.each([undefined, null, "", "   "])(
    "edit-diff with missing reason %j stays unlabeled (null)",
    (reason) => {
      expect(
        routeFounderFeedback({ kind: "edit", diff: "some edit", reason }),
      ).toBeNull();
    },
  );

  it("empty edit-diff stays unlabeled even with a reason", () => {
    expect(
      routeFounderFeedback({ kind: "edit", diff: "  ", reason: "why" }),
    ).toBeNull();
  });

  it("deletion without reason is unlabeled — never train on it", () => {
    expect(routeFounderFeedback({ kind: "delete" })).toBeNull();
  });

  it("deletion never routes to training even with a reason", () => {
    expect(
      routeFounderFeedback({ kind: "delete", reason: "not useful" }),
    ).toBeNull();
  });

  it("runtime-invalid skip reason (untrusted caller) stays unlabeled", () => {
    expect(
      routeFounderFeedback({
        kind: "skip",
        skipReason: "boring",
      } as unknown as FounderFeedback),
    ).toBeNull();
  });
});

describe("store passthrough of skipReason / targetStage", () => {
  const source = {
    community: "r/SaaS",
    threadId: "t3_vocab1",
    permalink: "https://reddit.com/r/SaaS/comments/t3_vocab1",
    postedAt: "2026-05-14T09:30:00.000Z",
  };
  const baseInput = {
    source,
    judgment: "no_reply" as const,
    excerpt: "" as const,
    why: "They already answered this two comments down.",
    tags: ["resolution"],
    consent: { consentToStore: true as const, useForLearning: true },
    policyVersion: "reply-policy@3",
  };

  beforeEach(async () => {
    process.env.VANTAGE_BACKEND = "memory";
    vi.resetModules();
    const { resetExemplarMemoryStore } = await import("@/lib/exemplars/store");
    resetExemplarMemoryStore();
  });

  it("persists a gate exemplar's skipReason and targetStage", async () => {
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    const view = await memoryExemplarStore.save("ws-1", {
      ...baseInput,
      skipReason: "already-answered",
      targetStage: "gate",
    });
    expect(view.skipReason).toBe("already-answered");
    expect(view.targetStage).toBe("gate");
    expect(view.judgment).toBe("no_reply");
  });

  it("drops invalid skipReason/targetStage values from untrusted callers", async () => {
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    const view = await memoryExemplarStore.save("ws-1", {
      ...baseInput,
      skipReason: "boring",
      targetStage: "prompt",
    } as never);
    expect(view.skipReason).toBeUndefined();
    expect(view.targetStage).toBeUndefined();
  });

  it("exemplars without the new fields stay valid (backward compatible)", async () => {
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    const view = await memoryExemplarStore.save("ws-1", baseInput);
    expect(view.skipReason).toBeUndefined();
    expect(view.targetStage).toBeUndefined();
  });
});
