import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DecideChoiceInput } from "@/lib/ai/decision";
import {
  SEO_CAPABILITIES,
  estimateRouteUsd,
} from "@/lib/dataforseo/capabilities";
import {
  SeoResearchUnsupportedError,
  planSeoResearch,
  type SeoCapabilityId,
  type SeoResearchRequest,
} from "@/lib/dataforseo/router";

const mocks = vi.hoisted(() => ({
  generateText: vi.fn(),
  neon: vi.fn(),
}));

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return { ...actual, generateText: mocks.generateText };
});

vi.mock("@neon/ai-sdk-provider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@neon/ai-sdk-provider")>();
  Object.assign(mocks.neon, actual.neon);
  mocks.neon.mockImplementation((modelId: string) => `model:${modelId}`);
  return { ...actual, neon: mocks.neon };
});

beforeEach(() => {
  mocks.generateText.mockReset();
  mocks.neon.mockClear();
});

function capabilityIds(): SeoCapabilityId[] {
  return Object.keys(SEO_CAPABILITIES) as SeoCapabilityId[];
}

/** Embed question and serp_snapshot closest; the rest are orthogonal. */
function embedForSerp() {
  const ids = capabilityIds();
  const serpIndex = ids.indexOf("serp_snapshot");
  return vi.fn(async (texts: string[]) =>
    texts.map((_, index) => (index === 0 || index === serpIndex + 1 ? [1, 0, 0] : [0, 1, 0])),
  );
}

function request(overrides: Partial<SeoResearchRequest> = {}): SeoResearchRequest {
  return {
    question: "what pages outrank us for this launch?",
    site: "example.com",
    market: "us",
    ...overrides,
  };
}

describe("SEO capability table", () => {
  it("lists all five DataForSEO capabilities with exact paths and descriptions", () => {
    expect(Object.keys(SEO_CAPABILITIES).sort()).toEqual(
      [
        "backlink_profile",
        "keyword_gap",
        "keyword_volume",
        "referring_domain_pull",
        "serp_snapshot",
      ].sort(),
    );
    expect(SEO_CAPABILITIES.keyword_gap.endpoint).toBe(
      "/v3/dataforseo_labs/google/domain_intersection/live",
    );
    expect(SEO_CAPABILITIES.keyword_volume.endpoint).toBe(
      "/v3/keywords_data/google_ads/search_volume/live",
    );
    expect(SEO_CAPABILITIES.serp_snapshot.endpoint).toBe(
      "/v3/serp/google/organic/live/advanced",
    );
    expect(SEO_CAPABILITIES.backlink_profile.endpoint).toBe("/v3/backlinks/backlinks/live");
    expect(SEO_CAPABILITIES.referring_domain_pull.endpoint).toBe(
      "/v3/backlinks/referring_domains/live",
    );

    for (const [id, capability] of Object.entries(SEO_CAPABILITIES)) {
      expect(capability.id).toBe(id);
      expect(capability.description.trim().length).toBeGreaterThan(0);
      expect(capability.estimateUsd).toBe(0.05);
    }
  });

  it("contains no GEO capabilities in the SEO table", () => {
    const keys = Object.keys(SEO_CAPABILITIES);
    for (const geo of [
      "llm_mention_scan",
      "chatgpt_answer_scrape",
      "perplexity_answer",
      "google_ai_overview",
    ]) {
      expect(keys).not.toContain(geo);
    }
  });

  it("estimates route cost from the table with a 0.05 non-empty minimum", () => {
    expect(estimateRouteUsd([])).toBe(0);
    expect(estimateRouteUsd(["serp_snapshot"])).toBe(0.05);
    expect(estimateRouteUsd(["keyword_gap", "serp_snapshot"])).toBe(0.1);
  });
});

describe("planSeoResearch", () => {
  it("uses tier 1 for an explicit valid capability", async () => {
    const embed = vi.fn();
    const decideChoice = vi.fn();
    const planNovel = vi.fn();

    const plan = await planSeoResearch(request({ capability: "serp_snapshot" }), {
      embed,
      decideChoice,
      planNovel,
    });

    expect(plan.tier).toBe(1);
    expect(plan.capabilities).toEqual(["serp_snapshot"]);
    expect(plan.estimateUsd).toBe(0.05);
    expect(plan.reason.length).toBeGreaterThan(0);
    expect(embed).not.toHaveBeenCalled();
    expect(decideChoice).not.toHaveBeenCalled();
    expect(planNovel).not.toHaveBeenCalled();
  });

  it("rejects an invalid explicit capability", async () => {
    await expect(
      planSeoResearch(request({ capability: "llm_mention_scan" }), {
        embed: vi.fn(),
        decideChoice: vi.fn(),
        planNovel: vi.fn(),
      }),
    ).rejects.toBeInstanceOf(SeoResearchUnsupportedError);
  });

  it("uses tier 1 for template matches, case-insensitive", async () => {
    const deps = {
      embed: vi.fn(async () => {
        throw new Error("embed should not be called");
      }),
      decideChoice: vi.fn(async () => {
        throw new Error("decideChoice should not be called");
      }),
      planNovel: vi.fn(async () => {
        throw new Error("planNovel should not be called");
      }),
    };

    const gap = await planSeoResearch(
      request({ question: "Keyword Gap for Example.com" }),
      deps,
    );
    expect(gap.tier).toBe(1);
    expect(gap.capabilities).toEqual(["keyword_gap"]);
    expect(gap.estimateUsd).toBe(0.05);

    const backlinks = await planSeoResearch(request({ question: "backlink profile" }), deps);
    expect(backlinks.tier).toBe(1);
    expect(backlinks.capabilities).toEqual(["backlink_profile"]);
    expect(backlinks.estimateUsd).toBe(0.05);
  });

  it("uses tier 3 with an embedding shortlist and the decision model", async () => {
    const embed = embedForSerp();
    const decideChoice = vi.fn(async (_input: DecideChoiceInput) => "serp_snapshot");
    const planNovel = vi.fn();

    const plan = await planSeoResearch(request(), { embed, decideChoice, planNovel });

    expect(plan.tier).toBe(3);
    expect(plan.capabilities).toEqual(["serp_snapshot"]);
    expect(plan.estimateUsd).toBe(0.05);
    expect(plan.reason.length).toBeGreaterThan(0);
    expect(embed).toHaveBeenCalledTimes(1);
    expect(decideChoice).toHaveBeenCalledTimes(1);
    expect(planNovel).not.toHaveBeenCalled();

    const decisionInput = decideChoice.mock.calls[0][0];
    const criteriaIds = Object.keys(decisionInput.question.criteria);
    expect(criteriaIds).toContain("serp_snapshot");
    expect(criteriaIds.length).toBeLessThanOrEqual(3);
  });

  it("falls through to tier 4 when the decision model returns an unusable choice", async () => {
    const planNovel = vi.fn(async () => [
      "keyword_gap",
      "serp_snapshot",
      "keyword_gap",
      "not_a_capability",
    ]);

    const plan = await planSeoResearch(request(), {
      embed: embedForSerp(),
      decideChoice: vi.fn(async () => "not_a_capability"),
      planNovel,
    });

    expect(plan.tier).toBe(4);
    expect(plan.capabilities).toEqual(["keyword_gap", "serp_snapshot"]);
    expect(plan.estimateUsd).toBe(0.1);
    expect(plan.reason.length).toBeGreaterThan(0);
    expect(planNovel).toHaveBeenCalledTimes(1);
  });

  it("falls through to tier 4 when the decision model throws", async () => {
    const planNovel = vi.fn(async () => ["keyword_gap", "serp_snapshot"]);

    const plan = await planSeoResearch(request(), {
      embed: embedForSerp(),
      decideChoice: vi.fn(async () => {
        throw new Error("decision model unavailable");
      }),
      planNovel,
    });

    expect(plan.tier).toBe(4);
    expect(plan.capabilities).toEqual(["keyword_gap", "serp_snapshot"]);
    expect(plan.estimateUsd).toBe(0.1);
    expect(plan.reason.length).toBeGreaterThan(0);
  });

  it("uses the default tier-4 DeepSeek planner and validates/dedupes returned ids", async () => {
    mocks.generateText.mockResolvedValue({
      output: {
        capabilities: [
          "keyword_gap",
          "serp_snapshot",
          "keyword_gap",
          "not_a_capability",
        ],
      },
    });

    const plan = await planSeoResearch(request(), {
      embed: embedForSerp(),
      decideChoice: vi.fn(async () => {
        throw new Error("decision model unavailable");
      }),
    });

    expect(plan.tier).toBe(4);
    expect(plan.capabilities).toEqual(["keyword_gap", "serp_snapshot"]);
    expect(plan.estimateUsd).toBe(0.1);
    expect(mocks.neon).toHaveBeenCalledWith("deepseek-v4-1-flash-1017");
    expect(mocks.generateText).toHaveBeenCalledTimes(1);
    const call = mocks.generateText.mock.calls[0][0] as {
      model: string;
      maxOutputTokens?: number;
      output?: unknown;
      prompt: string;
      system: string;
    };
    expect(call.model).toBe("model:deepseek-v4-1-flash-1017");
    expect(typeof call.maxOutputTokens).toBe("number");
    expect(call.maxOutputTokens).toBeLessThanOrEqual(400);
    expect(call.output).toBeDefined();
    expect(call.system).toContain("keyword_gap");
  });

  it("honors VANTAGE_CHAT_MODEL for the default tier-4 planner", async () => {
    mocks.generateText.mockResolvedValue({
      output: { capabilities: ["serp_snapshot"] },
    });

    const plan = await planSeoResearch(request(), {
      embed: embedForSerp(),
      decideChoice: vi.fn(async () => {
        throw new Error("decision model unavailable");
      }),
      env: { VANTAGE_CHAT_MODEL: "deepseek-custom" },
    });

    expect(plan.tier).toBe(4);
    expect(plan.capabilities).toEqual(["serp_snapshot"]);
    expect(mocks.neon).toHaveBeenCalledWith("deepseek-custom");
  });

  it("rejects empty or invalid planner ids and hides provider error details", async () => {
    mocks.generateText.mockResolvedValueOnce({
      output: { capabilities: ["not_a_capability"] },
    });
    await expect(
      planSeoResearch(request(), {
        embed: embedForSerp(),
        decideChoice: vi.fn(async () => {
          throw new Error("decision model unavailable");
        }),
      }),
    ).rejects.toBeInstanceOf(SeoResearchUnsupportedError);

    mocks.generateText.mockRejectedValueOnce(
      new Error("provider body with secret details"),
    );
    let caught: unknown;
    try {
      await planSeoResearch(request(), {
        embed: embedForSerp(),
        decideChoice: vi.fn(async () => {
          throw new Error("decision model unavailable");
        }),
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SeoResearchUnsupportedError);
    expect((caught as Error).message).not.toContain("secret");
    expect((caught as Error).message).not.toContain("provider body");
  });

  it("throws SeoResearchUnsupportedError when the novel planner returns no usable ids", async () => {
    await expect(
      planSeoResearch(request(), {
        embed: embedForSerp(),
        decideChoice: vi.fn(async () => {
          throw new Error("decision model unavailable");
        }),
        planNovel: vi.fn(async () => []),
      }),
    ).rejects.toBeInstanceOf(SeoResearchUnsupportedError);

    mocks.generateText.mockResolvedValueOnce({ output: { capabilities: [] } });
    await expect(
      planSeoResearch(request(), {
        embed: embedForSerp(),
        decideChoice: vi.fn(async () => {
          throw new Error("decision model unavailable");
        }),
      }),
    ).rejects.toBeInstanceOf(SeoResearchUnsupportedError);
  });
});
