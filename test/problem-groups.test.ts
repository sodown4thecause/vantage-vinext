import { describe, expect, it } from "vitest";

import type { CollectedConversation } from "@/lib/collectors/types";
import type { ProductProfile } from "@/lib/scoring/five-signals";
import { compareRanked, scoreConversation } from "@/lib/scoring/five-signals";
import {
  constraintsCompatible,
  extractConstraints,
  groupProblemThreads,
  platformRulesFor,
  usefulnessScore,
  type ProblemGroupPlan,
  type ProblemThreadInput,
} from "@/lib/queue/problem-groups";

const NOW = Date.parse("2026-12-17T12:00:00.000Z");
const WORKSPACE = "workspace-a";

const PROFILE: ProductProfile = {
  name: "ContextForDev",
  keywords: [
    "stripe",
    "webhook",
    "postgres",
    "pool",
    "docker",
    "permission",
    "typescript",
    "generics",
    "next.js",
    "build",
    "deploy",
    "api",
    "monorepo",
    "cache",
    "release",
  ],
};

function at(hoursAgo: number): string {
  return new Date(NOW - hoursAgo * 3_600_000).toISOString();
}

function conv(input: {
  url: string;
  title: string;
  text: string;
  postedAt?: string;
  metrics?: CollectedConversation["metrics"];
  provider?: string;
  sourceType?: CollectedConversation["provenance"]["sourceType"];
  mocked?: boolean;
}): CollectedConversation {
  return {
    url: input.url,
    title: input.title,
    text: input.text,
    ...(input.postedAt ? { postedAt: input.postedAt } : {}),
    ...(input.metrics ? { metrics: input.metrics } : {}),
    provenance: {
      provider: input.provider ?? "firecrawl_search",
      sourceType: input.sourceType ?? "web_search",
      mocked: input.mocked ?? false,
    },
  };
}

function row(
  conversation: CollectedConversation,
  extra: Partial<ProblemThreadInput> = {},
): ProblemThreadInput {
  return {
    workspaceId: WORKSPACE,
    conversation,
    resolution: "open",
    ...extra,
  };
}

/** A draftable problem body: 2+ profile keywords, a how-to question, length, numbers and a link. */
function usefulBody(core: string, link = "https://example.com/log/123"): string {
  return `${core} How do I fix this? Looking for recommendations from people who hit the same issue. I reproduced it twice with 2 failed attempts and captured the output in https://example.com/repro/123 (${link}). The logs show the same request failing after the second retry, so there is enough detail to answer against.`;
}

function textWithUrl(core: string): string {
  return `${core} How do I fix this? Looking for recommendations from people who hit the same issue. The output is at https://example.com/repro/123 and shows 2 failed retries with concrete values in the trace.`;
}

function planFor(rows: ProblemThreadInput[]): ProblemGroupPlan {
  return groupProblemThreads(rows, {
    workspaceId: WORKSPACE,
    profile: PROFILE,
    now: NOW,
    maxAgeHours: 72,
  });
}

function allGroupThreadUrls(plan: ProblemGroupPlan): string[] {
  return plan.groups.flatMap((group) => [
    ...(group.lead ? [group.lead.url] : []),
    ...group.alternatives.map((thread) => thread.url),
  ]);
}

describe("problem grouping (#150)", () => {
  it("dedupes canonical URLs, reposts and cross-posts before counting independent sources", () => {
    const launch = "Show HN: Acme monorepo cache release for Next.js teams";
    const launchBody =
      "We built Acme, a monorepo cache and release tool for Next.js teams. " +
      "It caches build output and shares artifacts across API and web packages. " +
      "Details and benchmarks at https://acme.example/release with 12 numbers. " +
      "Looking for feedback?";

    const copies = [
      conv({
        url: "https://www.reddit.com/r/nextjs/comments/abc123/launch/?utm_source=newsletter",
        title: launch,
        text: launchBody,
        postedAt: at(2),
        metrics: { likes: 40, replies: 10 },
      }),
      conv({
        url: "https://old.reddit.com/r/nextjs/comments/abc123/other_slug?ref=feed",
        title: launch,
        text: launchBody,
        postedAt: at(2),
      }),
      conv({
        url: "https://x.com/acme/status/999",
        title: launch,
        text: launchBody,
        postedAt: at(2),
        sourceType: "x",
      }),
      conv({
        url: "https://forum.example.com/t/acme-launch-55",
        title: launch,
        text: launchBody,
        postedAt: at(2),
      }),
      conv({
        url: "https://news.ycombinator.com/item?id=424242",
        title: launch,
        text: launchBody,
        postedAt: at(2),
      }),
    ];

    const plan = planFor(copies.map((conversation) => row(conversation)));

    expect(plan.groups).toHaveLength(1);
    const group = plan.groups[0]!;
    expect(group.independentSourceCount).toBe(1);
    expect(group.duplicateCopiesCollapsed).toBe(4);
    expect(group.openIssues).toBe(1);
    expect(group.claimEvidence).toBe("unverified_user_reports");

    // All five original threads are still retained, with their own fields.
    expect(group.lead).not.toBeNull();
    expect(group.lead?.platform).not.toBe("hn");
    expect(group.lead?.eligible).toBe(true);
    const retained = allGroupThreadUrls(plan).sort();
    expect(retained).toHaveLength(5);
    expect(group.researchLinks.map((thread) => thread.platform)).toContain("hn");

    const retainedThreads = [
      ...(group.lead ? [group.lead] : []),
      ...group.alternatives,
    ];
    const redditCopies = retainedThreads.filter((thread) =>
      thread.originalUrl.includes("reddit.com"),
    );
    expect(redditCopies).toHaveLength(2);
    expect(new Set(redditCopies.map((thread) => thread.sourceCluster)).size).toBe(1);
    const copy = redditCopies.find((thread) => thread.dedupeReason === "canonical_url");
    expect(copy).toBeDefined();
    expect(copy!.duplicateOf).toBeDefined();
    expect(copy!.originalUrl).toContain("utm_source");
    expect(copy!.url).not.toContain("utm_source");
    const oldCopy = redditCopies.find((thread) =>
      thread.originalUrl.includes("old.reddit.com"),
    )!;
    expect(oldCopy.url).not.toContain("ref=feed");
    expect(oldCopy.postedAt).toBe(at(2));
    expect(oldCopy.resolution).toBe("open");
    expect(oldCopy.platformRule).toBeDefined();
  });

  it("groups independent complaints about one problem while keeping materially different items apart", () => {
    const complaintA = row(
      conv({
        url: "https://reddit.com/r/stripe/comments/a1/webhook",
        title: "Stripe webhook signature validation returns 400 after rotating secret",
        text: textWithUrl(
          "Stripe webhook signature validation returns HTTP 400 after rotating the endpoint secret on Node 18 in Linux production.",
        ),
        postedAt: at(3),
      }),
    );
    const complaintB = row(
      conv({
        url: "https://forum.example.com/t/stripe-webhook-400",
        title: "Stripe webhook signature validation fails with 400 when endpoint secret changes",
        text: textWithUrl(
          "Stripe webhook signature validation fails with HTTP 400 after the endpoint secret changes on Node 18 in Linux production.",
        ),
        postedAt: at(2),
      }),
    );
    const differentError = row(
      conv({
        url: "https://reddit.com/r/stripe/comments/a2/webhook-401",
        title: "Stripe webhook signature validation returns 401 unauthorized after secret rotation",
        text: textWithUrl(
          "Stripe webhook signature validation returns HTTP 401 unauthorized after rotating the endpoint secret on Node 18 in Linux production.",
        ),
        postedAt: at(2),
      }),
    );
    const differentVersion = row(
      conv({
        url: "https://reddit.com/r/node/comments/a3/webhook-node22",
        title: "Stripe webhook signature validation returns 400 after rotating secret",
        text: textWithUrl(
          "Stripe webhook signature validation returns HTTP 400 after rotating the endpoint secret on Node 22 in Linux production.",
        ),
        postedAt: at(2),
      }),
    );
    const differentEnvironment = row(
      conv({
        url: "https://forum.example.com/t/stripe-webhook-windows",
        title: "Stripe webhook signature validation returns 400 after rotating secret",
        text: textWithUrl(
          "Stripe webhook signature validation returns HTTP 400 after rotating the endpoint secret on Node 18 on Windows production.",
        ),
        postedAt: at(2),
      }),
    );

    const plan = planFor([
      complaintA,
      complaintB,
      differentError,
      differentVersion,
      differentEnvironment,
    ]);

    // A + B group; each materially different constraint stays in its own group.
    expect(plan.groups).toHaveLength(4);
    const grouped = plan.groups.find((group) => {
      const urls = allGroupThreadUrls({ ...plan, groups: [group] });
      return urls.includes(complaintA.conversation.url) && urls.includes(complaintB.conversation.url);
    });
    expect(grouped).toBeDefined();
    expect(grouped!.independentSourceCount).toBe(2);
    expect(grouped!.reason).toContain("stripe");
    expect(grouped!.sharedTopics).toContain("stripe");
    expect(grouped!.lead).not.toBeNull();
    expect(grouped!.lead!.eligible).toBe(true);
    expect(grouped!.alternatives.some((thread) => thread.eligible)).toBe(true);

    const byUrl = new Map<string, string>();
    for (const group of plan.groups) {
      for (const url of allGroupThreadUrls({ ...plan, groups: [group] })) byUrl.set(url, group.id);
    }
    expect(byUrl.get(differentError.conversation.url)).not.toBe(byUrl.get(complaintA.conversation.url));
    expect(byUrl.get(differentVersion.conversation.url)).not.toBe(byUrl.get(complaintA.conversation.url));
    expect(byUrl.get(differentEnvironment.conversation.url)).not.toBe(
      byUrl.get(complaintA.conversation.url),
    );
  });

  it("shows one open follow-up among solved threads and keeps solved alternatives ineligible", () => {
    const solved = [1, 2, 3].map((i) =>
      row(
        conv({
          url: `https://reddit.com/r/docker/comments/s${i}/build`,
          title: `Docker build permission denied in pipeline variant ${i}`,
          text: textWithUrl(
            `Docker build fails with permission denied while copying files as a non-root user in pipeline variant ${i} on Linux.`,
          ),
          postedAt: at(4 + i),
        }),
        { resolution: "solved" },
      ),
    );
    const open = row(
      conv({
        url: "https://forum.example.com/t/docker-build-followup",
        title: "Docker build permission denied still fails after image rebuild",
        text: textWithUrl(
          "Docker build fails with permission denied copying files as a non-root user on Linux after rebuilding the image.",
        ),
        postedAt: at(1),
      }),
      { resolution: "open" },
    );

    const plan = planFor([...solved, open]);
    expect(plan.groups).toHaveLength(1);
    const group = plan.groups[0]!;
    expect(group.outcome).toBe("lead");
    expect(group.openIssues).toBe(1);
    expect(group.lead?.url).toBe(open.conversation.url);
    expect(group.lead?.resolution).toBe("open");
    for (const item of solved) {
      const alt = group.alternatives.find((thread) => thread.url === item.conversation.url);
      expect(alt).toBeDefined();
      expect(alt!.resolution).toBe("solved");
      expect(alt!.eligible).toBe(false);
      expect(alt!.ineligibleReasons).toContain("solved");
    }
  });

  it("keeps stale and undated threads out of the lead while retaining them as alternatives", () => {
    const fresh = row(
      conv({
        url: "https://reddit.com/r/postgres/comments/p1/pool",
        title: "Postgres connection pool exhaustion after deploy",
        text: textWithUrl(
          "Postgres connection pool exhaustion after deploy on Linux is returning timeout errors with 30 connections.",
        ),
        postedAt: at(1),
      }),
    );
    const stale = row(
      conv({
        url: "https://forum.example.com/t/postgres-pool-stale",
        title: "Postgres connection pool exhaustion after deploy (old thread)",
        text: textWithUrl(
          "Postgres connection pool exhaustion after deploy on Linux is returning timeout errors with 30 connections.",
        ),
        postedAt: at(24 * 10),
      }),
    );
    const undated = row(
      conv({
        url: "https://forum.example.com/t/postgres-pool-undated",
        title: "Postgres connection pool exhaustion after deploy (no date)",
        text: textWithUrl(
          "Postgres connection pool exhaustion after deploy on Linux is returning timeout errors with 30 connections.",
        ),
      }),
    );

    // Keep these as distinct discussions rather than cross-post duplicates.
    const distinct = [
      fresh,
      stale,
      undated,
    ].map((item, index) => ({
      ...item,
      conversation: {
        ...item.conversation,
        title: `${item.conversation.title} ${["alpha", "beta", "gamma"][index]}`,
        text: `${item.conversation.text} Distinct note ${["alpha", "beta", "gamma"][index]} ${["one", "two", "three"][index]} ${
          ["https://example.com/a", "https://example.com/b", "https://example.com/c"][index]
        }`,
      },
    }));

    const plan = planFor(distinct);
    const group = plan.groups.find((candidate) =>
      candidate.lead?.url === fresh.conversation.url,
    ) ?? plan.groups[0]!;

    // Fresh thread is the only lead; stale/undated are retained but ineligible.
    const all = plan.groups.flatMap((candidate) => [
      ...(candidate.lead ? [candidate.lead] : []),
      ...candidate.alternatives,
    ]);
    const staleThread = all.find((thread) => thread.originalUrl === stale.conversation.url)!;
    const undatedThread = all.find((thread) => thread.originalUrl === undated.conversation.url)!;
    expect(staleThread.eligible).toBe(false);
    expect(staleThread.ineligibleReasons).toContain("stale");
    expect(undatedThread.eligible).toBe(false);
    expect(undatedThread.ineligibleReasons).toContain("unknown_timestamp");

    const staleOnlyPlan = planFor([
      row(
        conv({
          url: "https://forum.example.com/t/old-only",
          title: "Old Docker build permission problem",
          text: textWithUrl("Docker build permission denied on Linux after copying files."),
          postedAt: at(24 * 30),
        }),
      ),
    ]);
    expect(staleOnlyPlan.groups).toHaveLength(1);
    expect(staleOnlyPlan.groups[0]!.outcome).toBe("empty");
    expect(staleOnlyPlan.groups[0]!.lead).toBeNull();
    expect(staleOnlyPlan.groups[0]!.emptyReason).toContain("stale");
    expect(group).toBeDefined();
  });

  it("respects exclusions and deletions and reports an honest empty result when no lead qualifies", () => {
    const excluded = row(
      conv({
        url: "https://reddit.com/r/stripe/comments/ex1/webhook",
        title: "Stripe webhook problem excluded by workspace",
        text: textWithUrl("Stripe webhook signature validation returns 400 on Node 18."),
        postedAt: at(1),
      }),
      { excluded: true, excludedReason: "blocked_by_community_rule" },
    );
    const deleted = row(
      conv({
        url: "https://reddit.com/r/stripe/comments/de1/webhook",
        title: "Stripe webhook problem deleted upstream",
        text: textWithUrl("Stripe webhook signature validation returns 400 on Node 18."),
        postedAt: at(1),
      }),
      { deleted: true },
    );
    const solved = row(
      conv({
        url: "https://reddit.com/r/stripe/comments/so1/webhook",
        title: "Stripe webhook signature validation solved already",
        text: textWithUrl(
          "Stripe webhook signature validation returns HTTP 400 on Node 18 and was resolved by rotating the endpoint secret.",
        ),
        postedAt: at(1),
      }),
      { resolution: "solved" },
    );

    const plan = planFor([excluded, deleted, solved]);

    expect(allGroupThreadUrls(plan)).not.toContain(excluded.conversation.url);
    expect(allGroupThreadUrls(plan)).not.toContain(deleted.conversation.url);
    expect(plan.omitted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          url: excluded.conversation.url,
          reason: "excluded",
          detail: "blocked_by_community_rule",
        }),
        expect.objectContaining({ url: deleted.conversation.url, reason: "deleted" }),
      ]),
    );
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]!.outcome).toBe("empty");
    expect(plan.groups[0]!.lead).toBeNull();
    expect(plan.groups[0]!.emptyReason).toContain("solved");
    expect(plan.groups[0]!.researchLinks).toEqual([]);
  });

  it("isolates workspaces and never leaks foreign-workspace rows", () => {
    const own = row(
      conv({
        url: "https://reddit.com/r/stripe/comments/own1/webhook",
        title: "Stripe webhook signature validation returns 400",
        text: textWithUrl("Stripe webhook signature validation returns HTTP 400 on Node 18."),
        postedAt: at(1),
      }),
    );
    const foreign = {
      workspaceId: "workspace-b",
      conversation: conv({
        url: "https://reddit.com/r/stripe/comments/foreign1/webhook",
        title: "SECRET FOREIGN WORKSPACE TITLE",
        text: textWithUrl("SECRET FOREIGN WORKSPACE BODY Stripe webhook signature validation returns HTTP 400 on Node 18."),
        postedAt: at(1),
        provider: "foreign-provider",
      }),
      resolution: "open" as const,
    };

    const plan = planFor([own, foreign]);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]!.independentSourceCount).toBe(1);
    expect(plan.stats.foreignWorkspace).toBe(1);
    const serialized = JSON.stringify(plan);
    expect(serialized).not.toContain("foreign1");
    expect(serialized).not.toContain("SECRET FOREIGN WORKSPACE");
    expect(serialized).not.toContain("foreign-provider");
    expect(allGroupThreadUrls(plan)).toEqual([own.conversation.url]);
  });

  it("keeps HN research-only, respects platform rule overrides, and shows research when no lead qualifies", () => {
    const hn = row(
      conv({
        url: "https://news.ycombinator.com/item?id=777",
        title: "Stripe webhook signature validation returns 400 on Node 18",
        text: textWithUrl("Stripe webhook signature validation returns HTTP 400 on Node 18."),
        postedAt: at(1),
      }),
      { platformRule: { researchOnly: false, leadEligible: true } },
    );
    const hnPlan = planFor([hn]);
    expect(hnPlan.groups).toHaveLength(1);
    const hnGroup = hnPlan.groups[0]!;
    expect(hnGroup.outcome).toBe("research");
    expect(hnGroup.lead).toBeNull();
    expect(hnGroup.researchLinks).toHaveLength(1);
    expect(hnGroup.researchLinks[0]!.platform).toBe("hn");
    expect(hnGroup.researchLinks[0]!.platformRule.researchOnly).toBe(true);
    expect(hnGroup.researchLinks[0]!.platformRule.leadEligible).toBe(false);
    expect(hnGroup.researchLinks[0]!.ineligibleReasons).toContain("research_only");

    // A platform rule can forbid leads (e.g. community rules), producing an honest empty result.
    const noLead = row(
      conv({
        url: "https://reddit.com/r/stripe/comments/nol1/webhook",
        title: "Stripe webhook signature validation returns 400",
        text: textWithUrl("Stripe webhook signature validation returns HTTP 400 on Node 18."),
        postedAt: at(1),
      }),
      { platformRule: { leadEligible: false } },
    );
    const noLeadPlan = planFor([noLead]);
    expect(noLeadPlan.groups[0]!.outcome).toBe("empty");
    expect(noLeadPlan.groups[0]!.lead).toBeNull();
    expect(noLeadPlan.groups[0]!.researchLinks).toEqual([]);

    // An HN link plus a Reddit thread: Reddit leads, HN stays a research link.
    const reddit = row(
      conv({
        url: "https://reddit.com/r/stripe/comments/combo/webhook",
        title: "Stripe webhook signature validation returns 400 after secret rotation",
        text: textWithUrl(
          "Stripe webhook signature validation returns HTTP 400 after rotating the endpoint secret on Node 18.",
        ),
        postedAt: at(1),
      }),
    );
    const comboPlan = planFor([hn, reddit]);
    expect(comboPlan.groups).toHaveLength(1);
    const combo = comboPlan.groups[0]!;
    expect(combo.lead?.platform).not.toBe("hn");
    expect(combo.lead?.url).toBe(reddit.conversation.url);
    expect(combo.researchLinks.map((thread) => thread.platform)).toEqual(["hn"]);
    expect(combo.independentSourceCount).toBe(2);

    expect(platformRulesFor("hn", { researchOnly: false, leadEligible: true })).toMatchObject({
      researchOnly: true,
      leadEligible: false,
    });
  });

  it("never lets popularity substitute for usefulness and never verifies repeated user claims", () => {
    const quiet = row(
      conv({
        url: "https://reddit.com/r/stripe/comments/quiet/webhook",
        title: "Stripe webhook signature validation returns 400 after secret rotation",
        text: `${textWithUrl(
          "Stripe webhook signature validation returns HTTP 400 after rotating the endpoint secret on Node 18.",
        )} Extra reproduction summary for the quiet thread with 2 attempts and a full log at https://example.com/quiet/repro/123.`,
        postedAt: at(1),
      }),
    );
    const viral = row(
      conv({
        url: "https://forum.example.com/t/viral-stripe-webhook",
        title: "Stripe webhook signature validation fails with 400 after secret rotation",
        text:
          "How do I fix Stripe webhook signature validation? Stripe webhook returns HTTP 400 after rotating the endpoint secret on Node 18. Details: 2 attempts, https://example.com/viral/123",
        postedAt: at(1),
        metrics: { likes: 5000, reposts: 1200, replies: 400 },
      }),
    );

    const plan = planFor([quiet, viral]);
    expect(plan.groups).toHaveLength(1);
    const group = plan.groups[0]!;
    expect(group.lead?.url).toBe(quiet.conversation.url);
    expect(group.claimEvidence).toBe("unverified_user_reports");

    // Same signals, different momentum => identical usefulness; popularity is excluded.
    const quietScore = scoreConversation(quiet.conversation, PROFILE, { now: NOW });
    const viralScore = scoreConversation(viral.conversation, PROFILE, { now: NOW });
    expect(viralScore.signals.momentum.score).toBeGreaterThan(quietScore.signals.momentum.score);
    const stripped = {
      ...viralScore,
      signals: { ...viralScore.signals, momentum: quietScore.signals.momentum },
    };
    expect(usefulnessScore(viralScore)).toBe(usefulnessScore(stripped));
  });

  it("compares duplicate rate, false merges, missed useful threads and top-five relevance against the ungrouped baseline", () => {
    const launchTitle = "Looking for feedback on Acme monorepo cache release";
    const launchText =
      "Acme monorepo cache and release tooling caches build artifacts for every package. " +
      "We are sharing 12 benchmarks and a rollout checklist for teams with 3 or more packages. " +
      "Looking for feedback on the monorepo cache release. Details and numbers are on https://acme.example/repro/123.";
    const launchUrls = [
      "https://reddit.com/r/programming/comments/launch1/acme",
      "https://x.com/acme/status/1001",
      "https://forum.example.com/t/acme-launch-1",
      "https://forum.example.com/t/acme-launch-2",
      "https://reddit.com/r/webdev/comments/launch2/acme",
    ];
    const launchRows = launchUrls.map((url, index) =>
      row(
        conv({
          url,
          title: launchTitle,
          text: launchText,
          postedAt: at(1),
          metrics: { likes: 5000 + index, reposts: 1000, replies: 200 },
          sourceType: url.includes("x.com") ? "x" : "web_search",
        }),
      ),
    );

    const usefulSpecs = [
      {
        url: "https://reddit.com/r/stripe/comments/u1/webhook",
        title: "Stripe webhook signature validation returns 400 after secret rotation",
        core: "Stripe webhook signature validation returns HTTP 400 after rotating the endpoint secret.",
      },
      {
        url: "https://forum.example.com/t/postgres-pool-1",
        title: "Postgres connection pool exhaustion on a busy host",
        core: "Postgres connection pool exhaustion on a busy host is returning timeout errors with 30 connections.",
      },
      {
        url: "https://reddit.com/r/docker/comments/u3/permission",
        title: "Docker permission denied copying files into image",
        core: "Docker permission denied when copying files as a non-root user into the image.",
      },
      {
        url: "https://forum.example.com/t/typescript-generics-1",
        title: "TypeScript generics inference fails for nested types",
        core: "TypeScript generics inference fails for nested types and returns an unknown type.",
      },
      {
        url: "https://reddit.com/r/nextjs/comments/u5/build",
        title: "Next.js build fails after route handler change",
        core: "Next.js build fails after a route handler change with a module resolution error.",
      },
      {
        url: "https://forum.example.com/t/deploy-webhook-1",
        title: "Deploy webhook times out on preview environments",
        core: "Deploy webhook times out on preview environments after 3 retries and 30 seconds.",
      },
    ];
    const usefulRows = usefulSpecs.map((spec) =>
      row(
        conv({
          url: spec.url,
          title: spec.title,
          text: usefulBody(spec.core, spec.url),
          postedAt: at(1),
        }),
      ),
    );

    const rows = [...launchRows, ...usefulRows];
    const plan = planFor(rows);

    const truth = new Map<string, { problem: string; useful: boolean }>();
    for (const launch of launchUrls) {
      truth.set(launch, { problem: "launch", useful: false });
    }
    for (const spec of usefulSpecs) {
      truth.set(spec.url, { problem: spec.title, useful: true });
    }
    const usefulUrls = new Set(usefulSpecs.map((spec) => spec.url));

    // Ungrouped baseline: every conversation is its own top-level unit, ranked by
    // the existing five-signal scorer (momentum included).
    const baselineRanked = rows
      .map((item) => ({
        conversation: item.conversation,
        score: scoreConversation(item.conversation, PROFILE, { now: NOW }),
      }))
      .sort(compareRanked);
    const baselineTop5 = baselineRanked.slice(0, 5);

    const baselineTop5Problems = baselineTop5.map(
      (item) => truth.get(item.conversation.url)!.problem,
    );
    const baselineTop5Relevant = baselineTop5.filter(
      (item) => truth.get(item.conversation.url)!.useful,
    ).length / 5;
    const baselineDuplicateUnits = new Set<string>();
    const seenProblems = new Set<string>();
    for (const item of baselineRanked) {
      const problem = truth.get(item.conversation.url)!.problem;
      if (seenProblems.has(problem)) baselineDuplicateUnits.add(item.conversation.url);
      seenProblems.add(problem);
    }
    const baselineDuplicateRate = baselineDuplicateUnits.size / baselineRanked.length;
    const baselineMissedUseful = [...usefulUrls].filter(
      (url) => !baselineTop5.some((item) => item.conversation.url === url),
    ).length;

    // Grouped: top-level units are the problem groups; leads are the surfaced threads.
    const groupedTop5 = plan.groups.slice(0, 5);
    const groupedTop5Relevance = groupedTop5.filter((group) => {
      const urls = [
        ...(group.lead ? [group.lead.url] : []),
        ...group.alternatives.map((thread) => thread.url),
      ];
      return urls.some((url) => truth.get(url)?.useful);
    }).length / 5;
    const groupedProblemSets = plan.groups.map((group) =>
      new Set(
        allGroupThreadUrls({ ...plan, groups: [group] })
          .map((url) => truth.get(url)?.problem)
          .filter((problem): problem is string => Boolean(problem)),
      ),
    );
    const groupedFalseMerges = groupedProblemSets.filter((set) => set.size > 1).length;
    const groupedDuplicateRate =
      plan.groups.length === 0
        ? 0
        : (plan.groups.length - new Set([...truth.values()].map((item) => item.problem)).size) /
          plan.groups.length;
    const groupedTop5LeadUrls = groupedTop5
      .map((group) => group.lead?.url)
      .filter((url): url is string => Boolean(url));
    const groupedMissedUseful = [...usefulUrls].filter(
      (url) => !groupedTop5LeadUrls.includes(url),
    ).length;

    expect(plan.groups).toHaveLength(7);
    expect(plan.groups.find((group) => group.independentSourceCount === 1)).toBeDefined();
    expect(groupedDuplicateRate).toBe(0);
    expect(groupedFalseMerges).toBe(0);
    expect(groupedDuplicateRate).toBeLessThan(baselineDuplicateRate);
    expect(baselineTop5Problems).toEqual(["launch", "launch", "launch", "launch", "launch"]);
    expect(baselineTop5Relevant).toBe(0);
    expect(groupedTop5Relevance).toBe(1);
    expect(groupedTop5Relevance).toBeGreaterThan(baselineTop5Relevant);
    expect(baselineMissedUseful).toBe(6);
    expect(groupedMissedUseful).toBeLessThan(baselineMissedUseful);
    expect(groupedFalseMerges).toBeLessThanOrEqual(0);
  });

  it("extracts constraints and rejects conflicting versions, errors and environments", () => {
    const a = extractConstraints(
      "Next.js 14.2 build fails with HTTP 401 on Windows inside Docker.",
    );
    const b = extractConstraints(
      "Next.js 15.0 build fails with HTTP 403 on Linux inside Docker.",
    );
    const c = extractConstraints(
      "Node 18 fails with ECONNREFUSED on Linux in production.",
    );
    const d = extractConstraints(
      "Node 22 fails with ECONNREFUSED on Linux in production.",
    );
    const permission = extractConstraints(
      "Docker build fails with permission denied on Linux.",
    );
    const oom = extractConstraints("Docker build fails with out of memory on Linux.");
    expect(constraintsCompatible(a, b)).toBe(false);
    expect(constraintsCompatible(c, d)).toBe(false);
    expect(constraintsCompatible(permission, oom)).toBe(false);
    expect(constraintsCompatible(c, c)).toBe(true);
    expect(extractConstraints("plain text without constraints").environments).toEqual([]);
  });

  it("keeps same keywords with different root causes apart", () => {
    const permission = row(
      conv({
        url: "https://reddit.com/r/docker/comments/root1/permission",
        title: "Docker build fails on Linux with permission denied",
        text: textWithUrl("Docker build fails on Linux with permission denied while copying files."),
        postedAt: at(1),
      }),
    );
    const oom = row(
      conv({
        url: "https://forum.example.com/t/docker-root-oom",
        title: "Docker build fails on Linux with out of memory",
        text: textWithUrl("Docker build fails on Linux with out of memory while compiling assets."),
        postedAt: at(1),
      }),
    );
    const plan = planFor([permission, oom]);
    expect(plan.groups).toHaveLength(2);
    const first = plan.groups.find((group) =>
      allGroupThreadUrls({ ...plan, groups: [group] }).includes(permission.conversation.url),
    );
    const second = plan.groups.find((group) =>
      allGroupThreadUrls({ ...plan, groups: [group] }).includes(oom.conversation.url),
    );
    expect(first?.id).not.toBe(second?.id);
  });

  it("is deterministic regardless of input order", () => {
    const rows = [
      row(
        conv({
          url: "https://reddit.com/r/stripe/comments/d1/webhook",
          title: "Stripe webhook signature validation returns 400 on Node 18",
          text: textWithUrl(
            "Stripe webhook signature validation returns HTTP 400 after rotating the endpoint secret on Node 18 in Linux.",
          ),
          postedAt: at(2),
        }),
      ),
      row(
        conv({
          url: "https://forum.example.com/t/stripe-webhook-d2",
          title: "Stripe webhook signature validation fails with 400 after secret rotation",
          text: textWithUrl(
            "Stripe webhook signature validation fails with HTTP 400 after rotating the endpoint secret on Node 18 in Linux.",
          ),
          postedAt: at(1),
        }),
      ),
    ];
    const forward = planFor(rows);
    const reversed = planFor([...rows].reverse());
    expect(reversed).toEqual(forward);
  });
});
