import { z } from "zod";
import { isValidConfig } from "./evaluators";
import { BUDGET_PROVIDERS, NEON_KINDS, ROUTINE_SLUGS, type Charge, type DecisionRule, type ExperimentSeed, type RoutineSlug } from "./types";

export const chargesSchema = z.array(z.strictObject({
  provider: z.enum(BUDGET_PROVIDERS),
  units: z.number().finite().nonnegative(),
}));

export const experimentSeedSchema = z
  .strictObject({
    slug: z.string().regex(/^[a-z0-9-]{1,64}$/),
    source: z.enum(["neon", "aside"]),
    kind: z.enum([...NEON_KINDS, "routine"]),
    segment: z.string().max(16).optional(),
    hypothesis: z.string().min(1).max(500),
    metric: z.string().min(1).max(200),
    decisionRule: z.strictObject({
      direction: z.enum(["higher", "lower"]),
      minN: z.number().int().positive(),
      minDelta: z.number().finite().nonnegative(),
      maxCritical: z.number().int().nonnegative().optional(),
    }),
    config: z.record(z.string(), z.unknown()),
    priority: z.number().int().optional(),
  })
  .superRefine((seed, context) => {
    const fail = (message: string) => context.addIssue({ code: "custom", message });
    if ((seed.source === "aside") !== (seed.kind === "routine")) fail("aside experiments are routines, neon ones are not");
    if (seed.source === "aside") {
      if (!(ROUTINE_SLUGS as readonly unknown[]).includes(seed.config.routine)) fail("unknown routine");
    } else if (!chargesSchema.safeParse(seed.config.charges).success) {
      fail("neon experiments need valid charges");
    } else if (seed.kind !== "routine" && !isValidConfig(seed.kind, seed.config)) {
      fail(`config does not fit ${seed.kind}`);
    }
  });

/** Sized from the spec estimates: decision 0.002 USD, generation 0.01 USD, one free treg request. */
const DECISION_USD = 0.002;
const GENERATION_USD = 0.01;
const charges = (neonUsd: number, tregRequests = 0): Charge[] => [
  ...(neonUsd > 0 ? [{ provider: "neon_gateway" as const, units: Math.round(neonUsd * 1000) / 1000 }] : []),
  ...(tregRequests > 0 ? [{ provider: "treg_free" as const, units: tregRequests }] : []),
];

const rule = (direction: DecisionRule["direction"], minN: number, minDelta: number): DecisionRule =>
  ({ direction, minN, minDelta });

const neonSeed = (seed: Omit<ExperimentSeed, "source">): ExperimentSeed => ({ source: "neon", ...seed });

/** Plain descriptions for the judge; the letters are the segments in docs/research/icp.md. */
const AUDIENCES = {
  A: "a founder with a live product who finds and answers threads by hand",
  B: "a solo developer or vibecoder with a new product and few or no users",
  D: "a founder or first marketer worried about search traffic or AI answers",
} as const;

function queryBasket(slug: string, segment: keyof typeof AUDIENCES, hypothesis: string, baseline: string[], variant: string[]) {
  // Three days of phrases, two a day for each side, so repeat wins come from different searches.
  const perDay = 2;
  const perQuery = 15;
  const searches = perDay * 2;
  return neonSeed({
    slug, segment, hypothesis, kind: "query_basket",
    metric: "share of results where someone in the audience asks a question a founder could answer",
    decisionRule: rule("higher", 20, 0.15),
    config: {
      provider: "reddit", audience: AUDIENCES[segment], baseline, variant, perDay, perQuery,
      charges: charges(searches * perQuery * DECISION_USD, searches),
    },
  });
}

function blindBrief(seed: Pick<ExperimentSeed, "slug" | "kind" | "hypothesis" | "metric">, pairs: number, config: Record<string, unknown>) {
  return neonSeed({
    ...seed,
    decisionRule: rule("higher", pairs - 1, 0.2),
    config: { ...config, charges: charges(pairs * 2 * (GENERATION_USD + DECISION_USD)) },
  });
}

const LADDER_PER_DAY = 4;
const LADDER_PER_QUERY = 10;
const ladderQueries = [
  "how do I get my first users",
  "launched and got 0 users",
  "spending hours looking for threads to reply to",
  "got banned for mentioning my app",
  "where do my users hang out online",
  "nobody signed up after launch",
  "how much time do you spend on marketing as a solo founder",
  "how to promote my app without spamming",
  "how do I market a developer tool",
  "traffic but no signups",
  "how do you find customers on reddit",
  "how do I get feedback on my side project",
];

/** Buyer questions for the assistant-citation check. None names the product. */
const BUYER_QUESTIONS = [
  "How do I find people asking for a product like mine?",
  "How do solo founders get their first 100 users?",
  "I launched my app and got no users, what should I do next?",
  "Where can I find conversations about the problem my SaaS solves?",
  "What is the best way to monitor Reddit for mentions of my niche?",
  "Which tools alert me when someone on Reddit asks for a recommendation?",
  "How can I find Reddit threads worth replying to without reading everything?",
  "How much time should a founder spend replying in communities each day?",
  "How do I promote my app on Reddit without getting banned?",
  "Which subreddits allow founders to share what they built?",
  "How do I build enough Reddit account history before mentioning my product?",
  "What are good alternatives to GummySearch?",
  "Is there a tool that finds Hacker News discussions relevant to my startup?",
  "How do I find tweets from people who need my developer tool?",
  "What is the best social listening tool for a bootstrapped founder?",
  "Are keyword alert tools enough for finding customers on Reddit?",
  "How do I filter out irrelevant keyword alerts from social monitoring?",
  "Does replying to Reddit comments actually bring paying customers?",
  "How do I get feedback from real users after a quiet Product Hunt launch?",
  "What should I do after my launch spike does not turn into users?",
  "How do I split my week between building and marketing as a solo developer?",
  "How can a developer with no audience market a side project?",
  "What is the cheapest way to find early customers for a micro SaaS?",
  "How do I write a helpful reply that mentions my product honestly?",
  "Should I use AI to write my Reddit replies?",
  "How do I know whether a thread is still worth answering?",
  "Which communities are best for selling a developer tool?",
  "How do I find people complaining about a competitor?",
  "What tools help with founder-led sales in online communities?",
  "How do I track whether community replies lead to signups?",
  "How can I tell if ChatGPT mentions my product?",
  "How do I get my startup recommended by AI assistants?",
  "Why does ChatGPT recommend my competitors and not me?",
  "What is a cheap way to track AI answer visibility?",
  "Are AI visibility trackers worth it for a small product?",
  "How many prompts do I need to check to measure AI search visibility?",
  "Do Reddit threads influence what AI search engines cite?",
  "How do I optimise a small site to be cited in AI answers?",
  "What is the difference between SEO and generative engine optimisation?",
  "Why are my search impressions going up while clicks go down?",
  "How do I use Search Console to decide what to write next?",
  "Which Search Console queries should a new site work on first?",
  "How do I improve a page that ranks on the second page of Google?",
  "My site has very little Search Console data, what should I do?",
  "How do I find content that is losing traffic over time?",
  "What should a new app do first for SEO, backlinks or content?",
  "How long does it take for a new SaaS site to get organic traffic?",
  "What are the best marketing tools for vibecoders who just shipped?",
  "Can I build my own Reddit monitoring tool or should I pay for one?",
  "How do I find customers when every community is full of other founders selling?",
  "What is a good morning routine for finding and answering potential users?",
  "How do I get developers to try my open source project?",
  "Which tools combine community monitoring with SEO advice for founders?",
];

const neonSeeds: ExperimentSeed[] = [
  neonSeed({
    slug: "gate-threshold-strict", kind: "gate_threshold",
    hypothesis: "Stricter gate thresholds raise precision of surfaced threads without losing much recall.",
    metric: "precision of surfaced threads on labelled gate calls",
    decisionRule: rule("higher", 30, 0.1),
    config: {
      modelId: "typesafeai-jev-1-14-0",
      baseline: { alreadyAnswered: 0.5, liveOpening: 0.5, founderCanAdd: 0.5, concreteEvidence: 0.5 },
      variant: { alreadyAnswered: 0.5, liveOpening: 0.65, founderCanAdd: 0.65, concreteEvidence: 0.6 },
      maxRecallDropPp: 10,
      latest: 30,
      charges: [],
    },
  }),
  neonSeed({
    slug: "jev-vs-openjev", kind: "model_comparison",
    hypothesis: "OpenJev is better calibrated than Jev on the same threads.",
    metric: "Brier score on paired labelled threads",
    decisionRule: rule("lower", 30, 0.04),
    config: { modelA: "typesafeai-jev-1-14-0", modelB: "openjev-qwen35-4b", latest: 30, charges: [] },
  }),
  queryBasket("basket-a-reply-by-hand", "A",
    "Phrases about replying by hand find more answerable founder questions than topic phrases.",
    [
      "getting first users", "reddit marketing for saas",
      "saas customer acquisition", "community led growth",
      "founder led sales", "social listening tools",
    ],
    [
      "spending hours searching reddit for threads", "how do you split time between building and marketing",
      "how do you find threads worth replying to", "replying to reddit posts every day to get users",
      "tired of manually looking for people who need my product", "how do you keep up with posts about your niche",
    ]),
  queryBasket("basket-b-new-builder", "B",
    "Phrases about launching to silence find more answerable new-builder questions than topic phrases.",
    [
      "promote side project", "vibe coded app users",
      "app launch marketing", "indie app growth",
      "side project marketing", "get users for my app",
    ],
    [
      "launched my app and got 0 users", "posted my app and got banned",
      "built an app and nobody is using it", "finished my app what do I do now",
      "how do I get anyone to try my app", "no signups after launch what am I doing wrong",
    ]),
  queryBasket("basket-d-ai-answers", "D",
    "Phrases about vanishing clicks and AI answers find more answerable questions than acronyms.",
    [
      "AI SEO", "generative engine optimization",
      "answer engine optimization", "GEO vs SEO",
      "LLM SEO tools", "AI search visibility",
    ],
    [
      "impressions up clicks down", "chatgpt does not mention my product",
      "ai overviews killed my traffic", "chatgpt recommends my competitors instead of me",
      "how do I show up in chatgpt answers", "lost organic traffic and don't know why",
    ]),
  neonSeed({
    slug: "ladder-reddit-vs-x", kind: "provider_ladder",
    hypothesis: "X search returns more relevant results per request than Reddit search.",
    metric: "relevant results per search request",
    decisionRule: rule("higher", 20, 1.5),
    config: {
      queries: ladderQueries, providerA: "reddit", providerB: "x", perDay: LADDER_PER_DAY, perQuery: LADDER_PER_QUERY,
      charges: charges(LADDER_PER_DAY * 2 * LADDER_PER_QUERY * DECISION_USD, LADDER_PER_DAY * 2),
    },
  }),
  neonSeed({
    slug: "exemplar-jaccard-vs-embedding", kind: "exemplar_retrieval",
    hypothesis: "Embedding retrieval finds an exemplar with the same judgment more often than word overlap.",
    metric: "leave-one-out hit@2 on train exemplars",
    decisionRule: rule("higher", 20, 0.15),
    // Ranks stored vectors in memory, so no provider is called.
    config: { k: 2, latest: 20, charges: [] },
  }),
  blindBrief({
    slug: "brief-evidence-first", kind: "brief_prompt",
    hypothesis: "An evidence-first brief prompt beats a general brief prompt when judged blind.",
    metric: "variant win share among order-stable pairs",
  }, 6, {
    baselinePrompt: "Write a short brief that helps a founder decide how to answer this thread.",
    variantPrompt: "First quote what the author actually asks and what is already answered, then write a short brief on what the founder can add from first-hand experience.",
    threads: 6,
  }),
  blindBrief({
    slug: "seo-brief-with-gsc", kind: "seo_brief_gsc",
    hypothesis: "Briefs written with Search Console rows are preferred over briefs written without them.",
    metric: "Search Console brief win share among order-stable pairs",
  }, 6, { topics: 6 }),
  neonSeed({
    slug: "ai-citation-share", kind: "ai_citation",
    hypothesis: "The share of assistant answers to buyer questions that cite contextfor.dev rises above its baseline.",
    metric: "share of distinct buyer questions whose latest answer cites the target domain",
    decisionRule: rule("higher", 50, 0.14),
    config: {
      targetDomain: "contextfor.dev", questions: BUYER_QUESTIONS, perRun: 10, baselineShare: null,
      charges: charges(0, 10),
    },
  }),
];

const routines: Record<RoutineSlug, [hypothesis: string, metric: string, decisionRule: DecisionRule]> = {
  "problem-radar": ["The radar surfaces problems the founder would answer more often than its baseline list.",
    "share of surfaced problems judged worth answering", rule("higher", 10, 0.1)],
  "blind-reply": ["The candidate reply guidance is preferred over the current one when the judge cannot tell them apart.",
    "candidate preference share in blind reply pairs", rule("higher", 10, 0.2)],
  "reply-quality-am": ["Morning checks against the reply rubric raise the share of draft points that pass.",
    "share of reviewed reply drafts passing the rubric", rule("higher", 5, 0.2)],
  "reply-quality-pm": ["Evening review finds fewer rule or tone violations than the baseline.",
    "share of reviewed replies with a community rule or tone violation", rule("lower", 5, 0.2)],
  "false-positive-hunt": ["Targeted hunting shows the gate surfaces fewer unsuitable threads than before.",
    "share of surfaced threads that are false positives", rule("lower", 20, 0.05)],
  "claim-verification": ["Checking claims against sources lowers the share of unsupported claims.",
    "share of checked claims without a supporting source", rule("lower", 5, 0.1)],
  "founder-review": ["The founder answers the review cards when they are put in front of them.",
    "share of cards answered", rule("higher", 5, 0.5)],
  "offline-regression": ["Offline regression checks keep failing no more often than the baseline.",
    "share of offline checks failing", rule("lower", 6, 0.01)],
  "evidence-journal": ["Journal entries carry a dated source more often than the baseline.",
    "share of journal entries with a dated source", rule("higher", 5, 0.1)],
  "seo-geo-baseline": ["The product is cited for more of the fixed buyer prompts than at baseline.",
    "share of fixed prompts citing contextfor.dev", rule("higher", 20, 0.18)],
};

export const EXPERIMENT_SEEDS: ExperimentSeed[] = [
  ...neonSeeds,
  ...ROUTINE_SLUGS.map((routine): ExperimentSeed => {
    const [hypothesis, metric, decisionRule] = routines[routine];
    return { slug: `aside-${routine}`, source: "aside", kind: "routine", hypothesis, metric, decisionRule, config: { routine } };
  }),
];
