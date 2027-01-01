import { describe, expect, it, vi } from "vitest";
import { createMeter, DAILY_LIMITS } from "../lib/experiments/budget";
import { evaluate, type EvaluatorPorts } from "../lib/experiments/evaluators";
import { PROVIDER_ESTIMATES } from "../lib/experiments/ports";
import { EXPERIMENT_SEEDS, experimentSeedSchema } from "../lib/experiments/registry";
import { NEON_KINDS, ROUTINE_SLUGS, type Charge } from "../lib/experiments/types";
import { runSeed } from "../scripts/experiments/seed";

const workspace = "dc559c97-64e4-47a1-8e65-80b4408131ca";
const neonSeeds = EXPERIMENT_SEEDS.filter((seed) => seed.source === "neon");
const asideSeeds = EXPERIMENT_SEEDS.filter((seed) => seed.source === "aside");

describe("experiment registry", () => {
  it("has 20 valid experiments with unique slugs: 10 neon over every kind, one per routine", () => {
    expect(EXPERIMENT_SEEDS).toHaveLength(20);
    for (const seed of EXPERIMENT_SEEDS) expect(experimentSeedSchema.parse(seed)).toEqual(seed);
    expect(new Set(EXPERIMENT_SEEDS.map((seed) => seed.slug)).size).toBe(20);
    expect(neonSeeds).toHaveLength(10);
    expect(new Set(neonSeeds.map((seed) => seed.kind))).toEqual(new Set(NEON_KINDS));
    expect(asideSeeds.map((seed) => seed.slug)).toEqual(ROUTINE_SLUGS.map((slug) => `aside-${slug}`));
    for (const seed of asideSeeds) {
      expect(seed.kind).toBe("routine");
      expect(seed.config).toEqual({ routine: seed.slug.slice("aside-".length) });
    }
    expect(new Set(asideSeeds.map((seed) => seed.hypothesis)).size).toBe(10);
    expect(new Set(asideSeeds.map((seed) => seed.metric)).size).toBe(10);
  });

  it("rejects unknown keys, wrong source/kind pairs and bad charges", () => {
    const neon = neonSeeds[0];
    const aside = asideSeeds[0];
    for (const bad of [
      { ...neon, status: "active" },
      { ...neon, kind: "routine" },
      { ...aside, kind: "query_basket" },
      { ...aside, config: { routine: "nope" } },
      { ...neon, hypothesis: "" },
      { ...neon, decisionRule: { direction: "up", minN: 1, minDelta: 0 } },
      { ...neon, config: { ...neon.config, charges: undefined } },
      { ...neon, config: { charges: [{ provider: "openai", units: 1 }] } },
      { ...neon, config: { charges: [{ provider: "neon_gateway", units: -1 }] } },
      // Valid charges, but nothing the evaluator for this kind can run.
      { ...neon, config: { charges: neon.config.charges } },
      { ...neon, config: { ...neon.config, surprise: 1 } },
    ]) {
      expect(experimentSeedSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("keeps a full day of ten runs well under the daily limits", () => {
    const totals: Record<string, number[]> = {};
    for (const seed of neonSeeds) {
      const charges = seed.config.charges as { provider: string; units: number }[];
      for (const { provider, units } of charges) (totals[provider] ??= []).push(units);
    }
    for (const [provider, units] of Object.entries(totals)) {
      const worstDay = 10 * Math.max(...units);
      expect(worstDay, provider).toBeLessThan(DAILY_LIMITS[provider as keyof typeof DAILY_LIMITS] / 2);
    }
  });

  it("uses at least 50 distinct buyer questions that never name the product", () => {
    const config = neonSeeds.find((seed) => seed.kind === "ai_citation")!.config as {
      questions: string[]; perRun: number; targetDomain: string; baselineShare: number | null;
    };
    expect(config.targetDomain).toBe("contextfor.dev");
    expect(new Set(config.questions.map((q) => q.toLowerCase())).size).toBeGreaterThanOrEqual(50);
    expect(new Set(config.questions).size).toBe(config.questions.length);
    expect(config.questions.join(" ")).not.toMatch(/vantage|context ?for ?\.?dev/i);
  });
});

describe("search experiments", () => {
  it("have three days of different phrases before any repeats", () => {
    for (const seed of neonSeeds.filter((item) => ["query_basket", "provider_ladder"].includes(item.kind))) {
      const config = seed.config as { perDay: number; queries?: string[]; baseline?: string[]; variant?: string[] };
      for (const list of [config.queries, config.baseline, config.variant]) {
        if (!list) continue;
        expect(new Set(list).size, seed.slug).toBe(list.length);
        expect(list.length, seed.slug).toBeGreaterThanOrEqual(config.perDay * 3);
        expect(list.length % config.perDay, seed.slug).toBe(0);
      }
    }
  });
});

describe("experiments:seed", () => {
  const env = { DATABASE_URL: "postgres://fake.invalid/test", CLIENT_ZERO_WORKSPACE_ID: workspace };
  const deps = (sql: unknown, file = "[]") => ({
    env,
    sql: sql as never,
    readFile: vi.fn(async () => file),
    log: vi.fn(),
  });

  it("dry run prints counts without touching the database", async () => {
    const sql = vi.fn();
    const d = deps(sql);
    await runSeed(["--dry-run"], { ...d, env: {} });
    expect(sql).not.toHaveBeenCalled();
    expect(d.log.mock.calls.join(" ")).toContain("20");
  });

  it("inserts only missing seeds as active and never overwrites", async () => {
    const sql = vi.fn(async (_parts: TemplateStringsArray, ..._values: unknown[]) => [] as unknown[]);
    await runSeed([], deps(sql));
    expect(sql).toHaveBeenCalledTimes(20);
    for (const [parts, ...values] of sql.mock.calls) {
      const query = parts.join("?");
      expect(query).toMatch(/insert into experiments/i);
      expect(query).toMatch(/on conflict \(workspace_id, slug\) do nothing/i);
      expect(query).not.toMatch(/do update/i);
      expect(values[0]).toBe(workspace);
      expect(values).toContain("active");
    }
  });

  it("sets the citation baseline on the existing experiment only", async () => {
    const sql = vi.fn(async (_parts: TemplateStringsArray, ..._values: unknown[]) => [{ slug: "ai-citation-share" }] as unknown[]);
    await runSeed(["--citation-baseline", "0.04"], deps(sql));
    expect(sql).toHaveBeenCalledTimes(1);
    const [parts, ...values] = sql.mock.calls[0];
    expect(parts.join("?")).toMatch(/update experiments[\s\S]*workspace_id = \?::uuid[\s\S]*slug = 'ai-citation-share'/i);
    expect(values).toEqual([0.04, workspace]);
    const before = sql.mock.calls.length;
    await runSeed(["--citation-baseline", "0.4", "--dry-run"], deps(sql));
    expect(sql.mock.calls).toHaveLength(before);
    for (const bad of ["", "2", "-1", "x"]) await expect(runSeed(["--citation-baseline", bad], deps(sql))).rejects.toThrow();
    sql.mockResolvedValueOnce([]);
    await expect(runSeed(["--citation-baseline", "0.1"], deps(sql))).rejects.toThrow("not found");
  });

  it("adds file entries as proposed", async () => {
    const sql = vi.fn(async (_parts: TemplateStringsArray, ..._values: unknown[]) => [] as unknown[]);
    sql.mockResolvedValue([{ slug: "extra-one" }]);
    const extra = { ...neonSeeds[0], slug: "extra-one" };
    await runSeed(["--file", "extra.json"], deps(sql, JSON.stringify([extra])));
    expect(sql).toHaveBeenCalledTimes(1);
    const [, ...values] = sql.mock.calls[0];
    expect(values).toContain("extra-one");
    expect(values).toContain("proposed");
    expect(values).not.toContain("active");
  });

  it("names proposals whose slug is already used instead of dropping them quietly", async () => {
    const sql = vi.fn(async (_parts: TemplateStringsArray, ...values: unknown[]) => (values.includes("new-one") ? [{ slug: "new-one" }] : []));
    const file = JSON.stringify([{ ...neonSeeds[0], slug: "new-one" }, { ...neonSeeds[0], slug: "old-one" }]);
    await expect(runSeed(["--file", "x.json"], deps(sql, file))).rejects.toThrow("slugs already used, not loaded: old-one");
  });

  it("writes nothing when a file entry is invalid or the workspace is not a UUID", async () => {
    const sql = vi.fn();
    const file = JSON.stringify([neonSeeds[0], { ...neonSeeds[1], status: "active" }]);
    await expect(runSeed(["--file", "x.json"], deps(sql, file))).rejects.toThrow();
    await expect(runSeed([], { ...deps(sql), env: { ...env, CLIENT_ZERO_WORKSPACE_ID: "all" } })).rejects.toThrow();
    expect(sql).not.toHaveBeenCalled();
  });
});

describe("seed configs against the real evaluators", () => {
  it.each(neonSeeds.map((seed) => [seed.slug, seed] as const))("%s parses and stays inside its reservation", async (_slug, seed) => {
    const meter = createMeter(seed.config.charges as Charge[]);
    let n = 0;
    const exemplar = (id: string) => ({
      id, split: "train", targetStage: "gate", judgment: "use", skipReason: null, tags: ["a"],
      excerpt: "text", source: { community: "c" }, createdAt: "2026-12-01T00:00:00Z",
    });
    const ports: EvaluatorPorts = {
      labels: async () => [],
      trainExemplars: async () => ({ views: [exemplar("1"), exemplar("2")] as never, embeddings: { "1": [1], "2": [1] } }),
      trainThreads: async (limit) => Array.from({ length: limit }, (_, i) => ({ source: "reddit", url: `https://r.invalid/${i}`, text: "t" })),
      gscRows: async () => Array.from({ length: 20 }, (_, i) => ({ query: `q${i}`, page: "p", clicks: 1, impressions: 10, position: 5, ctr: 0.1 })),
      citationHistory: async () => [],
      judge: async () => { meter.spend("neon_gateway", PROVIDER_ESTIMATES.decisionUsd); return "yes"; },
      generate: async () => { meter.spend("neon_gateway", PROVIDER_ESTIMATES.generationUsd); return "brief"; },
      search: async (_provider, _query, limit) => {
        meter.spend("treg_free", 1);
        return { items: Array.from({ length: limit }, () => ({ url: `https://s.invalid/${n++}`, text: "t" })), costUsd: 0 };
      },
      citations: async () => { meter.spend("treg_free", 1); return { urls: [], costUsd: 0 }; },
    };
    const outcome = await evaluate({ ...seed, id: "x", status: "active" }, ports, { day: "2027-01-01", index: 9 });
    expect(["done", "no_data"]).toContain(outcome.status);
  });
});
