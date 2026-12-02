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
  selectCompactContrastExemplars,
  type ContrastTarget,
} from "@/lib/exemplars/retrieval";
import {
  routeFounderFeedback,
  type ExemplarView,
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

let seq = 0;
function view(p: {
  community?: string;
  excerpt?: string;
  why?: string;
  tags?: string[];
  split?: "train" | "holdout";
  useForLearning?: boolean;
  status?: "saved" | "excluded";
  createdAt?: string;
  judgment?: "preferred" | "no_reply";
  targetStage?: "gate" | "brief";
} = {}): ExemplarView {
  seq += 1;
  const judgment = p.judgment ?? "preferred";
  return {
    id: `ex-${String(seq).padStart(4, "0")}`,
    source: {
      community: p.community ?? "r/SaaS",
      threadId: `t3_${seq}`,
      permalink: `https://reddit.com/r/SaaS/comments/t3_${seq}`,
      postedAt: "2026-05-01T00:00:00.000Z",
    },
    excerpt:
      p.excerpt ??
      (judgment === "no_reply"
        ? ""
        : "point them to the rollback section for token validity"),
    judgment,
    why: p.why ?? "concrete diagnosis of the token migration question",
    tags: p.tags ?? [],
    consent: { consentToStore: true, useForLearning: p.useForLearning ?? true },
    policyVersion: "reply-policy@3",
    weakerExcerpt: null,
    approvedDraftDiff: null,
    status: p.status ?? "saved",
    split: p.split ?? "train",
    createdAt: p.createdAt ?? "2026-05-01T00:00:00.000Z",
    ...(p.targetStage ? { targetStage: p.targetStage } : {}),
  };
}

const target: ContrastTarget = {
  community: "r/SaaS",
  title: "tokens expiring during auth migration",
  text: "existing tokens keep expiring after the migration rollback",
  tags: ["auth"],
};

describe("selectCompactContrastExemplars — mechanical k<=2 retrieval", () => {
  it("returns at most 2 exemplars by default even when 5 are eligible and similar", () => {
    const pool = Array.from({ length: 5 }, () => view());
    expect(selectCompactContrastExemplars(target, pool)).toHaveLength(2);
  });

  it("k=1 returns exactly the single best match", () => {
    const best = view({ excerpt: "tokens expiring during the auth migration rollback" });
    const worse = view({ excerpt: "unrelated pricing discussion" });
    const result = selectCompactContrastExemplars(target, [worse, best], { k: 1 });
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe(best.id);
  });

  it("k=2 returns two; k can never exceed 2 even if a caller forces it", () => {
    const pool = Array.from({ length: 6 }, () => view());
    expect(selectCompactContrastExemplars(target, pool, { k: 2 })).toHaveLength(2);
    expect(
      selectCompactContrastExemplars(target, pool, { k: 9 } as never),
    ).toHaveLength(2);
  });

  it("NEVER returns holdout exemplars, even the most similar ones", () => {
    const holdoutTwin = view({
      split: "holdout",
      excerpt: "tokens expiring during auth migration rollback existing tokens",
    });
    const train = view({ excerpt: "token migration advice" });
    const result = selectCompactContrastExemplars(target, [holdoutTwin, train]);
    expect(result.map((v) => v.id)).toEqual([train.id]);
    expect(
      selectCompactContrastExemplars(target, [holdoutTwin]),
    ).toEqual([]);
  });

  it("never returns ineligible exemplars (opt-out, excluded, empty why)", () => {
    const pool = [
      view({ useForLearning: false }),
      view({ status: "excluded" }),
      view({ why: "   " }),
    ];
    expect(selectCompactContrastExemplars(target, pool)).toEqual([]);
  });

  it("same-community exemplar outranks cross-community at equal text overlap", () => {
    const same = view({ community: "r/SaaS", excerpt: "token migration rollback" });
    const cross = view({ community: "r/programming", excerpt: "token migration rollback" });
    const result = selectCompactContrastExemplars(target, [cross, same], { k: 1 });
    expect(result[0]!.id).toBe(same.id);
  });

  it("higher token overlap wins within the same community", () => {
    const high = view({
      excerpt: "existing tokens keep expiring after the migration rollback",
    });
    const low = view({ excerpt: "generic agreement about migrations" });
    const result = selectCompactContrastExemplars(target, [low, high], { k: 1 });
    expect(result[0]!.id).toBe(high.id);
  });

  it("tag overlap contributes to similarity", () => {
    const tagged = view({ excerpt: "rollback advice", tags: ["auth"] });
    const untagged = view({ excerpt: "rollback advice", tags: [] });
    const result = selectCompactContrastExemplars(target, [untagged, tagged], { k: 1 });
    expect(result[0]!.id).toBe(tagged.id);
  });

  it("zero similarity returns nothing — never stuff unrelated examples", () => {
    const unrelated = view({
      community: "r/cooking",
      excerpt: "sourdough starter hydration ratios",
      why: "bread texture troubleshooting",
      tags: ["baking"],
    });
    expect(selectCompactContrastExemplars(target, [unrelated])).toEqual([]);
  });

  it("prompt budget stays flat as the store grows (1000 distractors)", () => {
    const relevant = [
      view({ excerpt: "tokens expiring during auth migration" }),
      view({ excerpt: "rollback keeps existing tokens valid" }),
    ];
    const distractors = Array.from({ length: 1000 }, (_, i) =>
      view({
        community: `r/topic${i}`,
        excerpt: `unrelated subject number ${i} about something else`,
        why: "different context entirely",
        tags: [`tag${i}`],
      }),
    );
    const result = selectCompactContrastExemplars(target, [
      ...distractors,
      ...relevant,
    ]);
    expect(result).toHaveLength(2);
    expect(result.map((v) => v.id).sort()).toEqual(relevant.map((v) => v.id).sort());
  });

  it("ties break deterministically: createdAt asc, then id asc", () => {
    const later = view({ createdAt: "2026-05-02T00:00:00.000Z" });
    const earlier = view({ createdAt: "2026-05-01T00:00:00.000Z" });
    const result = selectCompactContrastExemplars(target, [later, earlier]);
    expect(result.map((v) => v.id)).toEqual([earlier.id, later.id]);
    const a = view();
    const b = view();
    const tied = selectCompactContrastExemplars(target, [b, a]);
    expect(tied.map((v) => v.id)).toEqual([a.id, b.id]);
  });

  it("returns copies: mutating results cannot corrupt the store's views", () => {
    const original = view();
    const [copy] = selectCompactContrastExemplars(target, [original]);
    copy!.excerpt = "tampered";
    expect(original.excerpt).not.toBe("tampered");
  });
});

describe("review fix pass: mechanical k clamp + untrusted feedback types", () => {
  it("negative k clamps to zero — never returns all-but-one", () => {
    const pool = Array.from({ length: 5 }, () => view());
    expect(
      selectCompactContrastExemplars(target, pool, { k: -1 } as never),
    ).toEqual([]);
  });

  it.each([null, 42])(
    "untrusted edit diff %j stays unlabeled without throwing",
    (diff) => {
      expect(
        routeFounderFeedback({
          kind: "edit",
          diff,
          reason: "why",
        } as unknown as FounderFeedback),
      ).toBeNull();
    },
  );

  it("untrusted non-string reason stays unlabeled", () => {
    expect(
      routeFounderFeedback({
        kind: "edit",
        diff: "x",
        reason: 42,
      } as unknown as FounderFeedback),
    ).toBeNull();
  });

  it.each([null, undefined, 42, "skip", true])(
    "malformed feedback payload %j returns null without throwing",
    (payload) => {
      expect(
        routeFounderFeedback(payload as unknown as FounderFeedback),
      ).toBeNull();
    },
  );
});

describe("gate-stage exemplars never enter brief contrast retrieval", () => {
  it("excludes a highly similar gate no_reply exemplar from default brief retrieval", () => {
    const gateExample = view({
      targetStage: "gate",
      judgment: "no_reply",
      why: "tokens expiring during auth migration rollback — no reply was right",
    });
    const brief = view({ excerpt: "token migration advice" });
    const result = selectCompactContrastExemplars(target, [gateExample, brief]);
    expect(result.map((v) => v.id)).toEqual([brief.id]);
  });

  it("never lets a gate exemplar occupy a k<=2 brief slot even when it outranks everything", () => {
    const gateExample = view({
      targetStage: "gate",
      judgment: "no_reply",
      why: "tokens expiring during auth migration rollback existing tokens",
    });
    const pool = [gateExample, view({ excerpt: "generic agreement" })];
    expect(selectCompactContrastExemplars(target, pool)).toHaveLength(1);
    expect(
      selectCompactContrastExemplars(target, pool).map((v) => v.id),
    ).not.toContain(gateExample.id);
  });

  it("excludes no_reply exemplars from brief retrieval even without a targetStage", () => {
    const noReply = view({
      judgment: "no_reply",
      why: "tokens expiring during auth migration rollback",
    });
    const brief = view({ excerpt: "token migration advice" });
    const result = selectCompactContrastExemplars(target, [noReply, brief]);
    expect(result.map((v) => v.id)).toEqual([brief.id]);
  });

  it("excludes preferred exemplars with an empty excerpt from brief retrieval", () => {
    const empty = view({ excerpt: "" });
    const brief = view({ excerpt: "token migration advice" });
    const result = selectCompactContrastExemplars(target, [empty, brief]);
    expect(result.map((v) => v.id)).toEqual([brief.id]);
  });

  it("keeps backward compatibility: no targetStage + preferred excerpt stays eligible", () => {
    const legacy = view({ excerpt: "token migration advice" });
    expect(selectCompactContrastExemplars(target, [legacy])).toHaveLength(1);
  });

  it("explicit stage:'gate' selects gate-stage exemplars for gate training", () => {
    const gateExample = view({
      targetStage: "gate",
      judgment: "no_reply",
      why: "tokens expiring during auth migration rollback",
    });
    const brief = view({ excerpt: "token migration advice" });
    const result = selectCompactContrastExemplars(
      target,
      [gateExample, brief],
      { stage: "gate" },
    );
    expect(result.map((v) => v.id)).toEqual([gateExample.id]);
  });
});
