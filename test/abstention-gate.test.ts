/**
 * Slice 1 abstention gate (docs/thewayforward.md, PR #118).
 *
 * Policy pins:
 * - closed 4-value SkipReason enum, shared 1:1 with the founder skip UI;
 * - deterministic structural rules FIRST (zero model cost, 100% precision);
 * - residual judge is a pluggable seam; engagement metrics never reach it;
 * - fail-closed: without a wired judge the gate never hides a thread;
 * - shadow mode before enforcement + permanent ~10% exploration slice.
 */
import { describe, expect, it } from "vitest";
import {
  SKIP_REASONS,
  evaluateAbstentionGate,
  evaluateShadowOnFounderChoice,
  isSkipReason,
  type GateConfig,
  type GateThreadInput,
} from "@/lib/gate/abstention-gate";

/** Enforce with zero exploration: decision === the raw gate decision. */
const RAW: GateConfig = { mode: "enforce", explorationRate: 0 };

function thread(overrides: Partial<GateThreadInput> = {}): GateThreadInput {
  return {
    platform: "reddit",
    community: "r/SaaS",
    threadId: "t3_abc123",
    title: "How do you keep tokens valid during a migration?",
    body: "We're moving auth providers and existing tokens keep expiring. Any concrete workaround?",
    author: "op_user",
    flair: null,
    opReplies: [],
    ageHours: 3,
    ...overrides,
  };
}

describe("SkipReason vocabulary", () => {
  it("is the closed 4-value enum shared with the founder skip UI", () => {
    expect([...SKIP_REASONS]).toEqual([
      "already-answered",
      "no-concrete-opening",
      "nothing-new-from-this-founder",
      "insufficient-evidence",
    ]);
  });

  it("isSkipReason accepts only enum members", () => {
    expect(isSkipReason("already-answered")).toBe(true);
    expect(isSkipReason("insufficient-evidence")).toBe(true);
    expect(isSkipReason("boring")).toBe(false);
    expect(isSkipReason(undefined)).toBe(false);
    expect(isSkipReason(42)).toBe(false);
  });
});

describe("deterministic structural rules (zero model cost)", () => {
  it("(a) HN is research-links-only even with a perfect open question", async () => {
    const result = await evaluateAbstentionGate(
      thread({ platform: "hn", community: "hacker-news", threadId: "item-41234567" }),
      RAW,
    );
    expect(result.decision).toBe("skip");
    expect(result.reason).toBe("nothing-new-from-this-founder");
    expect(result.rule).toBe("hn_research_only");
    expect(result.researchLinksOnly).toBe(true);
  });

  it.each(["Solved", "Answered", "Resolved", "solved", "RESOLVED"])(
    "(b) Reddit flair %s skips as already-answered",
    async (flair) => {
      const result = await evaluateAbstentionGate(thread({ flair }), RAW);
      expect(result.decision).toBe("skip");
      expect(result.reason).toBe("already-answered");
      expect(result.rule).toBe("solved_flair");
      expect(result.researchLinksOnly).toBe(false);
    },
  );

  it("(b) X 'Resolved' flair skips as already-answered", async () => {
    const result = await evaluateAbstentionGate(
      thread({ platform: "x", flair: "Resolved" }),
      RAW,
    );
    expect(result.decision).toBe("skip");
    expect(result.reason).toBe("already-answered");
    expect(result.rule).toBe("solved_flair");
  });

  it("(b) unrelated flair does not trigger solved_flair", async () => {
    const result = await evaluateAbstentionGate(thread({ flair: "Discussion" }), RAW);
    expect(result.rule).not.toBe("solved_flair");
    expect(result.decision).toBe("surface");
  });

  it.each([
    "thanks, that worked",
    "fixed it",
    "solved!",
    "this worked",
    "Thank you! This worked perfectly.",
    "works now, appreciate it",
    "It didn't work at first, but now it worked",
  ])("(c) OP confirmation %j skips as already-answered", async (reply) => {
    const result = await evaluateAbstentionGate(thread({ opReplies: [reply] }), RAW);
    expect(result.decision).toBe("skip");
    expect(result.reason).toBe("already-answered");
    expect(result.rule).toBe("op_confirmed_solved");
  });

  it.each([
    "still not solved",
    "that worked for them, not me",
    "hasn't worked yet",
    "this worked before the update, now it's broken again",
  ])("(c) negated/qualified %j does NOT trigger op_confirmed_solved", async (reply) => {
    const result = await evaluateAbstentionGate(thread({ opReplies: [reply] }), RAW);
    expect(result.rule).not.toBe("op_confirmed_solved");
  });

  it.each([
    "fixed it, but it failed again",
    "that worked, but now it crashes",
    "this worked until it broke again",
  ])(
    "(c) same-reply relapse %j does NOT trigger op_confirmed_solved",
    async (reply) => {
      const result = await evaluateAbstentionGate(
        thread({ opReplies: [reply] }),
        RAW,
      );
      expect(result.rule).not.toBe("op_confirmed_solved");
    },
  );

  it.each([
    ["fixed it", "It broke again"],
    ["thanks, that worked", "spoke too soon, still failing"],
    ["this worked", "still seeing the error"],
    ["fixed it", "never mind"],
    ["works now", "still broken"],
  ])(
    "(c) a later relapse reply %j after %j overrides the earlier confirmation",
    async (confirm, relapse) => {
      const result = await evaluateAbstentionGate(
        thread({ opReplies: [confirm, relapse] }),
        RAW,
      );
      expect(result.rule).not.toBe("op_confirmed_solved");
    },
  );

  it("(c) a later confirmation after an earlier relapse still confirms", async () => {
    const result = await evaluateAbstentionGate(
      thread({ opReplies: ["It broke again", "fixed it after the restart"] }),
      RAW,
    );
    expect(result.rule).toBe("op_confirmed_solved");
  });

  it.each([
    "If this worked, I wouldn't be asking",
    "it worked for another user",
    "I assumed it worked",
    "wish this worked",
    "would have worked",
    "it worked for someone else",
    "I think it worked",
  ])(
    "(c) conditional/hypothetical/third-party %j does NOT trigger op_confirmed_solved",
    async (reply) => {
      const result = await evaluateAbstentionGate(
        thread({ opReplies: [reply] }),
        RAW,
      );
      expect(result.rule).not.toBe("op_confirmed_solved");
    },
  );

  it.each(["[deleted]", "[removed]"])(
    "(d) OP author %j skips as no-concrete-opening (op_unavailable)",
    async (author) => {
      const result = await evaluateAbstentionGate(thread({ author }), RAW);
      expect(result.decision).toBe("skip");
      expect(result.reason).toBe("no-concrete-opening");
      expect(result.rule).toBe("op_unavailable");
    },
  );

  it.each([undefined, null, "", "   "])(
    "(d) omitted/blank author %j is NOT op_unavailable (ingestion may omit it)",
    async (author) => {
      const result = await evaluateAbstentionGate(thread({ author }), RAW);
      expect(result.rule).not.toBe("op_unavailable");
      expect(result.decision).toBe("surface");
    },
  );

  it.each(["", "   ", "[deleted]", "[removed]"])(
    "(d) OP body %j skips as op_unavailable",
    async (body) => {
      const result = await evaluateAbstentionGate(thread({ body }), RAW);
      expect(result.decision).toBe("skip");
      expect(result.reason).toBe("no-concrete-opening");
      expect(result.rule).toBe("op_unavailable");
    },
  );

  it("(e) age past the configured reply window skips (ageHours > maxAgeHours)", async () => {
    const result = await evaluateAbstentionGate(thread({ ageHours: 49 }), {
      ...RAW,
      maxAgeHours: 48,
    });
    expect(result.decision).toBe("skip");
    expect(result.reason).toBe("already-answered");
    expect(result.rule).toBe("stale_reply_window");
  });

  it("(e) age exactly at the window is NOT stale", async () => {
    const result = await evaluateAbstentionGate(thread({ ageHours: 48 }), {
      ...RAW,
      maxAgeHours: 48,
    });
    expect(result.rule).not.toBe("stale_reply_window");
  });

  it("(e) per-community median reply window overrides the global default", async () => {
    const config: GateConfig = {
      ...RAW,
      maxAgeHours: 72,
      communityMaxAgeHours: { "r/SaaS": 24 },
    };
    const stale = await evaluateAbstentionGate(thread({ ageHours: 25 }), config);
    expect(stale.rule).toBe("stale_reply_window");
    const freshElsewhere = await evaluateAbstentionGate(
      thread({ community: "r/programming", ageHours: 25 }),
      config,
    );
    expect(freshElsewhere.rule).not.toBe("stale_reply_window");
  });

  it("rule precedence: HN beats flair; flair beats OP confirmation and unavailable OP", async () => {
    const hn = await evaluateAbstentionGate(
      thread({ platform: "hn", flair: "Solved", author: "[deleted]" }),
      RAW,
    );
    expect(hn.rule).toBe("hn_research_only");
    const reddit = await evaluateAbstentionGate(
      thread({ flair: "Solved", opReplies: ["fixed it"], author: "[deleted]" }),
      RAW,
    );
    expect(reddit.rule).toBe("solved_flair");
  });

  it("fresh open thread with no judge wired surfaces fail-closed", async () => {
    const result = await evaluateAbstentionGate(thread(), RAW);
    expect(result.decision).toBe("surface");
    expect(result.reason).toBeNull();
    expect(result.rule).toBe("residual_unwired");
    expect(result.rationale.length).toBeGreaterThan(0);
  });

  it("defaults to shadow mode: a would-skip still surfaces with shadowDecision", async () => {
    const result = await evaluateAbstentionGate(thread({ flair: "Solved" }));
    expect(result.mode).toBe("shadow");
    expect(result.decision).toBe("surface");
    expect(result.shadowDecision).toBe("skip");
    expect(result.reason).toBe("already-answered");
  });
});

describe("residual judge seam (ambiguous threads only)", () => {
  it("honors an async judge skip verdict with a valid reason", async () => {
    const result = await evaluateAbstentionGate(thread(), {
      ...RAW,
      judge: async () => ({
        decision: "skip",
        reason: "no-concrete-opening",
        rationale: "Rant with no ask.",
      }),
    });
    expect(result.decision).toBe("skip");
    expect(result.reason).toBe("no-concrete-opening");
    expect(result.rule).toBe("residual_judge");
    expect(result.rationale).toBe("Rant with no ask.");
  });

  it("honors a judge surface verdict", async () => {
    const result = await evaluateAbstentionGate(thread(), {
      ...RAW,
      judge: () => ({ decision: "surface", rationale: "Genuine open question." }),
    });
    expect(result.decision).toBe("surface");
    expect(result.reason).toBeNull();
    expect(result.rule).toBe("residual_judge");
  });

  it("strips ALL engagement metrics before calling the judge", async () => {
    let seen: unknown = null;
    await evaluateAbstentionGate(
      thread({
        metrics: { likes: 999, views: 10000, upvotes: 42, followers: 7, score: 123 },
      }),
      {
        ...RAW,
        judge: (input) => {
          seen = input;
          return { decision: "surface", rationale: "ok" };
        },
      },
    );
    expect(seen).toEqual({
      platform: "reddit",
      community: "r/SaaS",
      threadId: "t3_abc123",
      title: "How do you keep tokens valid during a migration?",
      body: "We're moving auth providers and existing tokens keep expiring. Any concrete workaround?",
      author: "op_user",
      flair: null,
      opReplies: [],
      ageHours: 3,
    });
    for (const key of ["metrics", "likes", "views", "upvotes", "followers", "score"]) {
      expect(seen).not.toHaveProperty(key);
    }
  });

  it("never calls the judge when a structural rule fires", async () => {
    let calls = 0;
    const result = await evaluateAbstentionGate(thread({ flair: "Solved" }), {
      ...RAW,
      judge: () => {
        calls += 1;
        return { decision: "surface", rationale: "should not run" };
      },
    });
    expect(calls).toBe(0);
    expect(result.rule).toBe("solved_flair");
  });

  it("fail-closed: a throwing judge surfaces instead of hiding the thread", async () => {
    const result = await evaluateAbstentionGate(thread(), {
      ...RAW,
      judge: () => {
        throw new Error("judge offline");
      },
    });
    expect(result.decision).toBe("surface");
    expect(result.rule).toBe("residual_error");
    expect(result.gateStatus).toBe("error");
    expect(result.errorReason).toContain("judge offline");
  });

  it("coerces a skip verdict with missing reason to insufficient-evidence", async () => {
    const result = await evaluateAbstentionGate(thread(), {
      ...RAW,
      judge: () => ({ decision: "skip", rationale: "unclear" }),
    });
    expect(result.decision).toBe("skip");
    expect(result.reason).toBe("insufficient-evidence");
  });

  it("coerces a skip verdict with an out-of-enum reason to insufficient-evidence", async () => {
    const result = await evaluateAbstentionGate(thread(), {
      ...RAW,
      judge: () =>
        ({ decision: "skip", reason: "boring", rationale: "unclear" }) as never,
    });
    expect(result.decision).toBe("skip");
    expect(result.reason).toBe("insufficient-evidence");
  });
});

describe("shadow mode + permanent exploration slice", () => {
  it("shadow: every would-skip surfaces with shadowDecision='skip', never exploration-flagged", async () => {
    const result = await evaluateAbstentionGate(thread({ flair: "Solved" }), {
      mode: "shadow",
      explorationRate: 1,
    });
    expect(result.decision).toBe("surface");
    expect(result.shadowDecision).toBe("skip");
    expect(result.reason).toBe("already-answered");
    expect(result.rule).toBe("solved_flair");
    expect(result.explorationFlag).toBeUndefined();
  });

  it("shadow: would-surface threads report shadowDecision='surface'", async () => {
    const result = await evaluateAbstentionGate(thread(), { mode: "shadow" });
    expect(result.decision).toBe("surface");
    expect(result.shadowDecision).toBe("surface");
  });

  it("enforce rate 0: would-skips hide with no exploration fields", async () => {
    const result = await evaluateAbstentionGate(thread({ flair: "Solved" }), RAW);
    expect(result.decision).toBe("skip");
    expect(result.explorationFlag).toBeUndefined();
    expect(result.originalGateDecision).toBeUndefined();
  });

  it("enforce rate 1: every would-skip surfaces flagged with originalGateDecision='skip'", async () => {
    const result = await evaluateAbstentionGate(thread({ flair: "Solved" }), {
      mode: "enforce",
      explorationRate: 1,
    });
    expect(result.decision).toBe("surface");
    expect(result.explorationFlag).toBe(true);
    expect(result.originalGateDecision).toBe("skip");
    expect(result.reason).toBe("already-answered");
    expect(result.rule).toBe("solved_flair");
  });

  it("enforce: would-surface threads are never exploration-flagged", async () => {
    const result = await evaluateAbstentionGate(thread(), {
      mode: "enforce",
      explorationRate: 1,
      judge: () => ({ decision: "surface", rationale: "open question" }),
    });
    expect(result.decision).toBe("surface");
    expect(result.explorationFlag).toBeUndefined();
  });

  it("exploration membership is hash-deterministic on the canonical thread key", async () => {
    const config: GateConfig = { mode: "enforce" }; // default rate 0.10
    const a = await evaluateAbstentionGate(thread({ flair: "Solved" }), config);
    const b = await evaluateAbstentionGate(
      thread({ flair: "Solved", body: "different body, same thread key" }),
      config,
    );
    expect(a.decision).toBe(b.decision);
    expect(a.explorationFlag).toBe(b.explorationFlag);
  });

  it("default explorationRate surfaces ~10% of would-skips (5-15% over 200 threads)", async () => {
    let surfaced = 0;
    for (let i = 0; i < 200; i += 1) {
      const result = await evaluateAbstentionGate(
        thread({ flair: "Solved", threadId: `t3_probe_${i}` }),
        { mode: "enforce" },
      );
      if (result.decision === "surface") {
        surfaced += 1;
        expect(result.explorationFlag).toBe(true);
        expect(result.originalGateDecision).toBe("skip");
      }
    }
    expect(surfaced).toBeGreaterThanOrEqual(10);
    expect(surfaced).toBeLessThanOrEqual(30);
  });

  it("clamps out-of-range exploration rates into [0,1]", async () => {
    const all = await evaluateAbstentionGate(thread({ flair: "Solved" }), {
      mode: "enforce",
      explorationRate: 7,
    });
    expect(all.decision).toBe("surface");
    const none = await evaluateAbstentionGate(thread({ flair: "Solved" }), {
      mode: "enforce",
      explorationRate: -3,
    });
    expect(none.decision).toBe("skip");
  });

  it("NaN exploration rate falls back to the default instead of disabling the slice", async () => {
    let surfaced = 0;
    for (let i = 0; i < 200; i += 1) {
      const result = await evaluateAbstentionGate(
        thread({ flair: "Solved", threadId: `t3_nan_${i}` }),
        { mode: "enforce", explorationRate: Number.NaN },
      );
      if (result.decision === "surface") surfaced += 1;
    }
    expect(surfaced).toBeGreaterThanOrEqual(10);
    expect(surfaced).toBeLessThanOrEqual(30);
  });

  it("NaN exploration rate samples exactly like the default configuration", async () => {
    for (let i = 0; i < 50; i += 1) {
      const probe = thread({ flair: "Solved", threadId: `t3_nan_cmp_${i}` });
      const byDefault = await evaluateAbstentionGate(probe, { mode: "enforce" });
      const byNaN = await evaluateAbstentionGate(probe, {
        mode: "enforce",
        explorationRate: Number.NaN,
      });
      expect(byNaN.decision).toBe(byDefault.decision);
      expect(byNaN.explorationFlag).toBe(byDefault.explorationFlag);
    }
  });
});

describe("evaluateShadowOnFounderChoice (#91 side-panel pasted threads)", () => {
  it("emits probableFalseSkip=true when the gate would skip a founder-chosen thread", async () => {
    const { gate, probableFalseSkip } = await evaluateShadowOnFounderChoice(
      thread({ flair: "Solved" }),
    );
    expect(probableFalseSkip).toBe(true);
    expect(gate.decision).toBe("surface");
    expect(gate.shadowDecision).toBe("skip");
    expect(gate.reason).toBe("already-answered");
  });

  it("probableFalseSkip=false on a founder-chosen open thread", async () => {
    const { gate, probableFalseSkip } = await evaluateShadowOnFounderChoice(thread());
    expect(probableFalseSkip).toBe(false);
    expect(gate.decision).toBe("surface");
  });

  it("runs silently in shadow semantics even when config.mode='enforce'", async () => {
    const { gate, probableFalseSkip } = await evaluateShadowOnFounderChoice(
      thread({ flair: "Solved" }),
      { mode: "enforce", explorationRate: 0 },
    );
    expect(gate.mode).toBe("shadow");
    expect(gate.decision).toBe("surface");
    expect(gate.explorationFlag).toBeUndefined();
    expect(probableFalseSkip).toBe(true);
  });

  it("flags residual-judge skips on founder-chosen threads too", async () => {
    const { probableFalseSkip } = await evaluateShadowOnFounderChoice(thread(), {
      judge: () => ({
        decision: "skip",
        reason: "no-concrete-opening",
        rationale: "rant",
      }),
    });
    expect(probableFalseSkip).toBe(true);
  });
});

describe("review fix pass: malformed verdicts, interrogatives, calibration", () => {
  it.each([null, undefined, {}, { decision: "banana" }, { decision: "SKIP" }])(
    "malformed judge verdict %j surfaces fail-closed (no crash, no silent skip)",
    async (verdict) => {
      const result = await evaluateAbstentionGate(thread(), {
        ...RAW,
        judge: () => verdict as never,
      });
      expect(result.decision).toBe("surface");
      expect(result.rule).toBe("residual_error");
      expect(result.gateStatus).toBe("error");
      expect(result.errorReason).toBeTruthy();
    },
  );

  it("coerces a non-string rationale to a string", async () => {
    const result = await evaluateAbstentionGate(thread(), {
      ...RAW,
      judge: () =>
        ({
          decision: "skip",
          reason: "already-answered",
          rationale: { evil: 1 },
        }) as never,
    });
    expect(result.decision).toBe("skip");
    expect(typeof result.rationale).toBe("string");
  });

  it.each([
    "it worked?",
    "Works now?",
    "That worked but now the app crashes",
    "that worked yesterday, today the login is broken",
  ])("OP %j does NOT trigger op_confirmed_solved", async (reply) => {
    const result = await evaluateAbstentionGate(thread({ opReplies: [reply] }), RAW);
    expect(result.rule).not.toBe("op_confirmed_solved");
  });

  it("founder-chosen HN thread is a policy skip, not a probable false skip", async () => {
    const { gate, probableFalseSkip } = await evaluateShadowOnFounderChoice(
      thread({ platform: "hn", community: "hacker-news", threadId: "item-1" }),
    );
    expect(gate.shadowDecision).toBe("skip");
    expect(gate.researchLinksOnly).toBe(true);
    expect(probableFalseSkip).toBe(false);
  });
});

describe("OctoSift status: surface | skip | error (never conflated)", () => {
  it("records status 'skip' for a deterministic structural skip", async () => {
    const result = await evaluateAbstentionGate(thread({ flair: "Solved" }), RAW);
    expect(result.gateStatus).toBe("skip");
    expect(result.errorReason).toBeUndefined();
  });

  it("records status 'surface' for a normally surfaced thread", async () => {
    const result = await evaluateAbstentionGate(thread(), RAW);
    expect(result.gateStatus).toBe("surface");
    expect(result.errorReason).toBeUndefined();
  });

  it("records status 'skip' for a residual-judge skip, not 'error'", async () => {
    const result = await evaluateAbstentionGate(thread(), {
      ...RAW,
      judge: () => ({
        decision: "skip",
        reason: "no-concrete-opening",
        rationale: "rant",
      }),
    });
    expect(result.gateStatus).toBe("skip");
    expect(result.errorReason).toBeUndefined();
  });

  it("records status 'surface' for a residual-judge surface, not 'error'", async () => {
    const result = await evaluateAbstentionGate(thread(), {
      ...RAW,
      judge: () => ({ decision: "surface", rationale: "open question" }),
    });
    expect(result.gateStatus).toBe("surface");
  });

  it("a throwing residual judge surfaces fail-open with status 'error' + errorReason", async () => {
    const result = await evaluateAbstentionGate(thread(), {
      ...RAW,
      judge: () => {
        throw new Error("judge offline");
      },
    });
    expect(result.decision).toBe("surface");
    expect(result.gateStatus).toBe("error");
    expect(result.rule).toBe("residual_error");
    expect(result.errorReason).toContain("judge offline");
  });

  it("a malformed residual verdict surfaces fail-open with status 'error'", async () => {
    const result = await evaluateAbstentionGate(thread(), {
      ...RAW,
      judge: () => ({ decision: "banana" }) as never,
    });
    expect(result.decision).toBe("surface");
    expect(result.gateStatus).toBe("error");
    expect(result.errorReason).toBeTruthy();
  });

  it("an ingestion thread-load failure surfaces fail-open with status 'error'", async () => {
    const result = await evaluateAbstentionGate(
      thread({ loadError: "fetch failed: 502 from upstream" }),
      RAW,
    );
    expect(result.decision).toBe("surface");
    expect(result.gateStatus).toBe("error");
    expect(result.rule).toBe("thread_load_error");
    expect(result.errorReason).toContain("502");
    expect(result.rule).not.toBe("op_confirmed_solved");
  });

  it("shadow mode keeps a load error as status 'error' and never hides the thread", async () => {
    const result = await evaluateAbstentionGate(
      thread({ loadError: "timeout" }),
      { mode: "shadow" },
    );
    expect(result.decision).toBe("surface");
    expect(result.gateStatus).toBe("error");
    expect(result.errorReason).toContain("timeout");
  });

  it("shadow mode: a would-skip keeps status 'surface' with shadowDecision 'skip'", async () => {
    const result = await evaluateAbstentionGate(thread({ flair: "Solved" }), {
      mode: "shadow",
    });
    expect(result.decision).toBe("surface");
    expect(result.gateStatus).toBe("surface");
    expect(result.shadowDecision).toBe("skip");
  });

  it("enforce exploration slice surfaces with status 'surface', not 'skip'", async () => {
    const result = await evaluateAbstentionGate(thread({ flair: "Solved" }), {
      mode: "enforce",
      explorationRate: 1,
    });
    expect(result.decision).toBe("surface");
    expect(result.gateStatus).toBe("surface");
    expect(result.originalGateDecision).toBe("skip");
  });

  it("an empty-string judge throw still records status 'error' with a non-empty errorReason", async () => {
    const result = await evaluateAbstentionGate(thread(), {
      ...RAW,
      judge: () => {
        throw "";
      },
    });
    expect(result.decision).toBe("surface");
    expect(result.gateStatus).toBe("error");
    expect(result.errorReason).toBeTruthy();
  });
});
