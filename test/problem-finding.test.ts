import { describe, expect, it } from "vitest";

import type { CollectedConversation } from "@/lib/collectors/types";
import type { ProblemGroup, ProblemGroupPlan, ProblemThreadInput } from "@/lib/queue/problem-groups";
import { groupProblemThreads } from "@/lib/queue/problem-groups";
import { formatProblemFinding, formatProblemFindings } from "@/lib/queue/problem-finding";
import { clusterProblemGroupsSemantically } from "@/lib/queue/semantic-clusters";
import type { ProductProfile } from "@/lib/scoring/five-signals";

const NOW = Date.parse("2026-12-17T12:00:00.000Z");
const WORKSPACE = "workspace-a";

const PROFILE: ProductProfile = {
  name: "ContextForDev",
  keywords: ["stripe", "webhook", "postgres", "docker", "permission", "deploy"],
};

function at(hoursAgo: number): string {
  return new Date(NOW - hoursAgo * 3_600_000).toISOString();
}

function conv(input: {
  url: string;
  title: string;
  text: string;
  postedAt?: string;
}): CollectedConversation {
  return {
    url: input.url,
    title: input.title,
    text: input.text,
    ...(input.postedAt ? { postedAt: input.postedAt } : {}),
    provenance: {
      provider: "firecrawl_search",
      sourceType: "web_search",
      mocked: false,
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

const redditComplaint = row(
  conv({
    url: "https://reddit.com/r/stripe/comments/a1/webhook",
    title: "Stripe webhook signature validation returns 400 after rotating secret",
    text: textWithUrl(
      "Stripe webhook signature validation returns HTTP 400 after rotating the endpoint secret on Node 18 in Linux production.",
    ),
    postedAt: at(3),
  }),
);

const forumComplaint = row(
  conv({
    url: "https://forum.example.com/t/stripe-webhook-400",
    title: "Stripe webhook signature validation fails with 400 when endpoint secret changes",
    text: textWithUrl(
      "Stripe webhook signature validation fails with HTTP 400 after the endpoint secret changes on Node 18 in Linux production.",
    ),
    postedAt: at(2),
  }),
);

const hnThread = row(
  conv({
    url: "https://news.ycombinator.com/item?id=4242",
    title: "Ask HN: Stripe webhook signature validation returns 400 after secret rotation",
    text: textWithUrl(
      "Stripe webhook signature validation returns HTTP 400 after rotating the endpoint secret on Node 18 in Linux production. Discussion about signature headers and retry handling.",
    ),
    postedAt: at(1),
  }),
);

async function leadGroupWithResearch(): Promise<ProblemGroup> {
  const redditPlan = planFor([redditComplaint, forumComplaint]);
  const hnPlan = planFor([hnThread]);
  expect(redditPlan.groups).toHaveLength(1);
  expect(hnPlan.groups).toHaveLength(1);
  const combinedPlan: ProblemGroupPlan = {
    ...redditPlan,
    groups: [...redditPlan.groups, ...hnPlan.groups],
    stats: { ...redditPlan.stats, groups: 2 },
  };
  const merged = await clusterProblemGroupsSemantically(combinedPlan, {
    embed: async (texts) => texts.map(() => [1, 0]),
  });
  expect(merged.groups).toHaveLength(1);
  return merged.groups[0]!;
}

describe("formatProblemFinding", () => {
  it("renders a concise text-first finding with real counts, lead sentence and labelled evidence", () => {
    const plan = planFor([redditComplaint, forumComplaint]);
    expect(plan.groups).toHaveLength(1);
    const group = plan.groups[0]!;
    const text = formatProblemFinding(group);

    expect(text.split("\n")[0]).toBe(`Recurring problem: ${group.title}`);
    expect(text).toContain(
      `${group.independentSourceCount} independent conversations across 2 platforms.`,
    );
    expect(text).toContain(`${group.openIssues} remain unresolved.`);
    expect(text).toContain("One has a strong opportunity for a useful contribution.");
    expect(text).toContain("Research links: 0.");
    expect(text).toContain("Evidence:");
    expect(group.lead).not.toBeNull();
    expect(text).toContain(`- [lead | ${group.lead!.platform} | open]`);
    expect(text).toContain(group.lead!.url);
    const alternative = group.alternatives[0]!;
    expect(text).toContain(`- [alternative | ${alternative.platform} | open]`);
    expect(text).toContain(alternative.url);

    const summaryText = formatProblemFinding(group, {
      summary: "  Stripe signature failures after secret rotation  ",
    });
    expect(summaryText.split("\n")[0]).toBe(
      "Recurring problem: Stripe signature failures after secret rotation",
    );
  });

  it("labels HN links research-only and honestly reports no eligible lead", () => {
    const plan = planFor([hnThread]);
    expect(plan.groups).toHaveLength(1);
    const group = plan.groups[0]!;
    expect(group.outcome).toBe("research");
    const text = formatProblemFinding(group);

    expect(text).toContain("1 independent conversation across 1 platform.");
    expect(text).toContain("1 remains unresolved.");
    expect(text).toContain("No eligible lead right now.");
    expect(text).toContain("Research links: 1.");
    expect(text).toContain("- [research-only | hn | open]");
    expect(text).toContain(hnThread.conversation.url);
    expect(text).not.toContain("[lead |");
  });

  it("keeps merged research links labelled and counts them without inventing data", async () => {
    const group = await leadGroupWithResearch();
    expect(group.independentSourceCount).toBe(3);
    expect(group.researchLinks).toHaveLength(1);
    const text = formatProblemFinding(group);

    expect(text).toContain("3 independent conversations across 3 platforms.");
    expect(text).toContain(`${group.openIssues} remain unresolved.`);
    expect(text).toContain("One has a strong opportunity for a useful contribution.");
    expect(text).toContain("Research links: 1.");
    expect(text).toContain("- [research-only | hn | open]");
    expect(text).toContain(hnThread.conversation.url);
    expect(text).not.toContain("- [lead | hn |");
  });

  it("shows the honest empty reason when no thread is eligible", () => {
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
    const plan = planFor([solved]);
    const group = plan.groups[0]!;
    expect(group.outcome).toBe("empty");
    expect(group.emptyReason).toBeTruthy();

    const text = formatProblemFinding(group);
    expect(text).toContain("No eligible lead right now.");
    expect(text).toContain(group.emptyReason!);
    expect(text).toContain("Research links: 0.");
  });

  it("bounds link output and reports how many real links were omitted", () => {
    const plan = planFor([redditComplaint, forumComplaint]);
    const group = plan.groups[0]!;
    const text = formatProblemFinding(group, { maxLinks: 1 });

    expect(text).toContain(`- [lead | ${group.lead!.platform} | open]`);
    expect(text).toContain(group.lead!.url);
    const alternative = group.alternatives[0]!;
    expect(text).not.toContain(alternative.url);
    expect(text).toContain("(+1 more evidence link)");
  });

  it("honours maxChars with an explicit truncation marker", () => {
    const plan = planFor([redditComplaint, forumComplaint]);
    const text = formatProblemFinding(plan.groups[0]!, { maxChars: 120 });
    expect(text.length).toBeLessThanOrEqual(120);
    expect(text).toContain("[truncated]");
  });
});

describe("formatProblemFindings", () => {
  it("handles an empty plan honestly", () => {
    const plan = planFor([]);
    expect(plan.groups).toEqual([]);
    expect(formatProblemFindings(plan)).toBe("No recurring problems found.");
  });

  it("formats several findings and limits groups with an honest omitted count", () => {
    const base = planFor([redditComplaint, forumComplaint]).groups[0]!;
    const groups = [1, 2, 3, 4].map((index) => ({
      ...base,
      id: `problem:test${index}`,
      title: `Problem group ${index}`,
    }));
    const plan: ProblemGroupPlan = {
      ...planFor([redditComplaint, forumComplaint]),
      groups,
      stats: { ...planFor([redditComplaint, forumComplaint]).stats, groups: groups.length },
    };

    const text = formatProblemFindings(plan, { maxGroups: 2, maxLinks: 1 });
    expect(text).toContain("Recurring problem: Problem group 1");
    expect(text).toContain("Recurring problem: Problem group 2");
    expect(text).not.toContain("Problem group 3");
    expect(text).toContain("2 more problem groups not shown.");
    expect(text).toContain("(+1 more evidence link)");
  });

  it("applies per-group summaries and a global character bound", () => {
    const base = planFor([redditComplaint, forumComplaint]).groups[0]!;
    const plan: ProblemGroupPlan = {
      ...planFor([redditComplaint, forumComplaint]),
      groups: [{ ...base, id: "problem:sum", title: "Raw title" } as ProblemGroup],
      stats: { ...planFor([redditComplaint, forumComplaint]).stats, groups: 1 },
    };
    const text = formatProblemFindings(plan, {
      summaries: { "problem:sum": "Custom synthesized summary" },
      maxChars: 180,
    });
    expect(text).toContain("Recurring problem: Custom synthesized summary");
    expect(text.length).toBeLessThanOrEqual(180);
    expect(text).toContain("[truncated]");
  });
});
