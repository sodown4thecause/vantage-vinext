import { describe, expect, it, vi } from "vitest";

import { writeGuidance } from "../lib/advice/guidance";
import { isExpired, planPublish, resolve } from "../lib/advice/resolve";
import type { Claim } from "../lib/advice/types";

const today = "2026-12-31";
let n = 0;
function claim(domain: string, tier: Claim["tier"], stance: Claim["stance"], over: Partial<Claim> = {}): Claim {
  n += 1;
  return {
    id: `c${n}`, url: `https://${domain}/${n}`, title: "t", domain, tier, stance,
    statement: `${domain} says ${stance}.`, quote: "a quote long enough to be stored", sampleSize: null,
    publishedAt: "2026-10-01", seenAt: today, ...over,
  };
}
const run = (claims: Claim[], platformRule = false) => resolve(claims, today, { platformRule });

describe("resolve", () => {
  it("finds nothing in no claims or in one non-platform source", () => {
    expect(run([])).toEqual({ outcome: "none" });
    expect(run([claim("ahrefs.com", 3, "do")])).toEqual({ outcome: "none" });
  });

  it("settles on two independent domains or one platform document", () => {
    expect(run([claim("ahrefs.com", 3, "do"), claim("moz.com", 4, "do")]))
      .toMatchObject({ outcome: "settled", stance: "do", bestTier: 3, domains: 2, newestEvidence: "2026-10-01" });
    expect(run([claim("google.com", 1, "no_effect")]))
      .toMatchObject({ outcome: "settled", stance: "no_effect", bestTier: 1, domains: 1 });
  });

  it("counts a domain once, and the same company once", () => {
    expect(run([claim("ahrefs.com", 3, "do"), claim("ahrefs.com", 3, "do")])).toEqual({ outcome: "none" });
    expect(run([claim("semrush.com", 3, "do"), claim("searchengineland.com", 4, "do")])).toEqual({ outcome: "none" });
    const both = run([claim("google.com", 1, "do"), claim("blog.google", 1, "do")]);
    expect(both).toMatchObject({ domains: 1 });
  });

  it("lets a domain's newest claim win", () => {
    const result = run([
      claim("ahrefs.com", 3, "do", { publishedAt: "2025-09-01" }),
      claim("ahrefs.com", 3, "no_effect", { publishedAt: "2026-09-01" }),
      claim("moz.com", 4, "no_effect"),
    ]);
    expect(result).toMatchObject({ outcome: "settled", stance: "no_effect", domains: 2 });
  });

  it("calls two tier-3 studies that disagree contested, with both sides", () => {
    const result = run([claim("ahrefs.com", 3, "do"), claim("seerinteractive.com", 3, "no_effect")]);
    expect(result).toMatchObject({ outcome: "contested", stance: "depends", domains: 1 });
    if (result.outcome === "none") throw new Error("expected a result");
    expect(result.sides.map((side) => side.stance).sort()).toEqual(["do", "no_effect"]);
    expect(result.claims).toHaveLength(2);
  });

  it("needs twice the weight of the next stance", () => {
    // 2 + 2 against 2 is exactly double; 2 + 1 against 2 is not.
    expect(run([claim("ahrefs.com", 3, "do"), claim("sparktoro.com", 3, "do"), claim("seerinteractive.com", 3, "avoid")]))
      .toMatchObject({ outcome: "settled", stance: "do" });
    expect(run([claim("ahrefs.com", 3, "do"), claim("moz.com", 4, "do"), claim("seerinteractive.com", 3, "avoid")]))
      .toMatchObject({ outcome: "contested" });
  });

  it("does not settle a heavy lone domain without a platform document", () => {
    expect(run([claim("arxiv.org", 2, "do"), claim("moz.com", 4, "avoid")])).toMatchObject({ outcome: "contested" });
  });

  it("weights newer evidence more", () => {
    const old = { publishedAt: "2025-03-01" };
    expect(run([
      claim("ahrefs.com", 3, "do"), claim("sparktoro.com", 3, "do"),
      claim("seerinteractive.com", 3, "avoid", old), claim("moz.com", 4, "avoid", old),
    ])).toMatchObject({ outcome: "settled", stance: "do" });
  });

  it("drops evidence older than 24 months unless it is a platform document", () => {
    const stale = { publishedAt: "2024-06-01" };
    expect(run([claim("ahrefs.com", 3, "do", stale), claim("moz.com", 4, "do", stale)])).toEqual({ outcome: "none" });
    expect(run([claim("google.com", 1, "do", stale)])).toMatchObject({ outcome: "settled" });
  });

  it("ages an undated claim from when it was last seen", () => {
    const seen = (seenAt: string) => ({ publishedAt: null, seenAt });
    expect(run([claim("ahrefs.com", 3, "do", seen("2026-12-01")), claim("moz.com", 4, "do", seen("2026-12-01"))]))
      .toMatchObject({ outcome: "settled", newestEvidence: null });
    expect(run([claim("ahrefs.com", 3, "do", seen("2024-01-01")), claim("moz.com", 4, "do", seen("2024-01-01"))]))
      .toEqual({ outcome: "none" });
  });

  it("lets the platform outrank everyone on its own rules, and only there", () => {
    const claims = [
      claim("google.com", 1, "no_effect"),
      claim("ahrefs.com", 3, "do"), claim("sparktoro.com", 3, "do"),
      claim("moz.com", 4, "do"), claim("ipullrank.com", 4, "do"),
    ];
    expect(run(claims, true)).toMatchObject({ outcome: "settled", stance: "no_effect", domains: 1 });
    expect(run(claims, false)).toMatchObject({ outcome: "contested" });
    expect(run([claim("google.com", 1, "do"), claim("openai.com", 1, "avoid")], true))
      .toMatchObject({ outcome: "contested" });
  });
});

describe("publish plan", () => {
  const evidence = [claim("ahrefs.com", 3, "avoid"), claim("moz.com", 4, "avoid")];
  const next = run(evidence);
  const live = { id: "p1", stance: "do" as const, status: "settled" as const, claimIds: ["old"], reviewBy: "2027-01-30", bestTier: 2 as const, newestEvidence: null };

  it("publishes a first position and a settled flip", () => {
    expect(planPublish(next, null, today)).toBe("publish");
    expect(planPublish(next, live, today)).toBe("publish");
  });

  it("turns a flip that is not settled into contested, never a new verdict", () => {
    const split = run([claim("ahrefs.com", 3, "avoid"), claim("seerinteractive.com", 3, "do")]);
    expect(split).toMatchObject({ outcome: "contested", stance: "depends" });
    expect(planPublish(split, live, today)).toBe("publish");
  });

  it("only extends when stance, status and claims are the same", () => {
    if (next.outcome === "none") throw new Error("expected a position");
    const same = { ...live, stance: "avoid" as const, claimIds: evidence.map((c) => c.id).reverse(), bestTier: next.bestTier, newestEvidence: next.newestEvidence };
    expect(planPublish(next, same, today)).toBe("extend");
    expect(planPublish(next, { ...same, claimIds: [evidence[0]!.id] }, today)).toBe("publish");
    expect(planPublish(next, { ...same, newestEvidence: "2020-01-01" }, today)).toBe("publish");
  });

  it("supersedes on no evidence only once the live position has expired", () => {
    const none = run([]);
    expect(planPublish(none, null, today)).toBe("keep");
    expect(planPublish(none, live, today)).toBe("keep");
    expect(planPublish(none, { ...live, reviewBy: "2026-12-17" }, today)).toBe("keep");
    expect(planPublish(none, { ...live, reviewBy: "2026-12-16" }, today)).toBe("expire");
    expect(isExpired("2026-12-16", today)).toBe(true);
  });
});

describe("guidance text", () => {
  const settled = () => {
    const result = run([
      claim("ahrefs.com", 3, "no_effect", { statement: "A study of 300,000 domains found no effect.", quote: "no effect across 300,000 domains" }),
      claim("moz.com", 4, "no_effect", { statement: "Practitioners saw no change." }),
      claim("seerinteractive.com", 3, "do", { statement: "A losing view with 90% lift.", publishedAt: "2025-02-01" }),
      claim("sparktoro.com", 3, "no_effect", { statement: "Logs show crawlers skip it." }),
    ]);
    if (result.outcome !== "settled") throw new Error("expected settled");
    return result;
  };
  const question = "Does publishing llms.txt increase AI citations?";
  const fallback = "A study of 300,000 domains found no effect. Practitioners saw no change. Logs show crawlers skip it.";

  it("uses the model's text, written from the winning claims only", async () => {
    const generate = vi.fn(async (_prompt: string) => "Skip llms.txt for citations: 300000 domains showed no effect.");
    expect(await writeGuidance({ question, resolution: settled(), generate }))
      .toBe("Skip llms.txt for citations: 300000 domains showed no effect.");
    expect(generate.mock.calls[0]![0]).not.toContain("A losing view");
  });

  it.each([
    ["an invented number", "Citations rise 37% without it."],
    ["a losing number", "Some saw 90% lift."],
    ["over 80 words", "word ".repeat(81)],
    ["a link", "Read https://evil.example now."],
    ["nothing", "  "],
  ])("falls back to the claim statements on %s", async (_name, answer) => {
    expect(await writeGuidance({ question, resolution: settled(), generate: async () => answer })).toBe(fallback);
  });

  it("falls back when the model call fails", async () => {
    expect(await writeGuidance({ question, resolution: settled(), generate: async () => { throw new Error("x"); } })).toBe(fallback);
  });

  it("states both sides of a disagreement with who found what, without a model", async () => {
    const result = run([claim("ahrefs.com", 3, "do", { statement: "It lifted citations." }), claim("seerinteractive.com", 3, "no_effect", { statement: "No lift was seen." })]);
    if (result.outcome !== "contested") throw new Error("expected contested");
    const generate = vi.fn(async (_prompt: string) => "one side only");
    const text = await writeGuidance({ question, resolution: result, generate });
    expect(text).toMatch(/^Sources disagree\./);
    expect(text).toContain("ahrefs.com (yes): It lifted citations.");
    expect(text).toContain("seerinteractive.com (no measurable effect): No lift was seen.");
    expect(generate).not.toHaveBeenCalled();
  });
});

describe("a live position whose evidence is gone", () => {
  const live = { id: "p", stance: "do" as const, status: "settled" as const, claimIds: ["a", "b"], reviewBy: "2027-02-01", bestTier: 2 as const, newestEvidence: null };
  it("expires at once instead of waiting for its review date", () => {
    expect(planPublish({ outcome: "none" }, live, today, new Set(["a"]))).toBe("expire");
    expect(planPublish({ outcome: "none" }, live, today, new Set(["a", "b"]))).toBe("keep");
  });
});
