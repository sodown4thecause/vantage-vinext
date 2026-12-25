import { splitForThread } from "@/lib/exemplars/store";
import { canonicalizePermalink } from "@/lib/exemplars/types";

import {
  FAKE_FOUNDERS,
  fakeFounderEmail,
  fakeWorkspaceSlug,
  type FakeFounder,
} from "./fake-founders";

const SEED_AT = "2026-12-24T15:00:00.000Z";
const SEED_AT_FIX = Date.parse(SEED_AT);

function fnv1a(text: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function hex(value: number): string {
  return value.toString(16).padStart(8, "0");
}

/** Stable UUID-shaped id from a name, so re-running the seed is idempotent. */
export function deterministicUuid(name: string): string {
  const a = hex(fnv1a(`a:${name}`));
  const b = hex(fnv1a(`b:${name}`));
  const c = hex(fnv1a(`c:${name}`));
  const d = hex(fnv1a(`d:${name}`));
  const variant = ((parseInt(d.slice(0, 1), 16) & 0x3) | 0x8).toString(16);
  return `${a}-${b.slice(0, 4)}-4${b.slice(4, 7)}-${variant}${c.slice(1, 4)}-${c.slice(4, 8)}${d}`;
}

export type FakeWorkspacePlan = ReturnType<typeof buildFakeWorkspacePlan>;

export function buildFakeWorkspacePlan(founder: FakeFounder) {
  const slug = founder.slug;
  const userId = `fake-founder-${slug}`;
  const workspaceId = deterministicUuid(`workspace:${slug}`);
  const runId = deterministicUuid(`run:${slug}`);
  const thread1Id = deterministicUuid(`thread:${slug}:1`);
  const thread2Id = deterministicUuid(`thread:${slug}:2`);
  const pick1Id = deterministicUuid(`pick:${slug}:1`);
  const pick2Id = deterministicUuid(`pick:${slug}:2`);
  const decisionId = deterministicUuid(`decision:${slug}:2`);
  const thread1Url = `https://example.test/fake/${slug}/thread-1`;
  const thread2Url = `https://example.test/fake/${slug}/thread-2`;

  let exemplarThread1 = `fake-${slug}-ex-0`;
  let exemplarThread2 = `fake-${slug}-ex-1`;
  for (let i = 0; splitForThread("reddit", exemplarThread1) !== "train" && i < 100; i += 1) {
    exemplarThread1 = `fake-${slug}-ex-${i + 2}`;
  }
  for (let i = 0; splitForThread("reddit", exemplarThread2) !== "train" && i < 100; i += 1) {
    exemplarThread2 = `fake-${slug}-ex-b${i}`;
  }
  const briefPermalink = canonicalizePermalink(
    `https://example.test/fake/${slug}/exemplar-brief`,
  );
  const gatePermalink = canonicalizePermalink(
    `https://example.test/fake/${slug}/exemplar-gate`,
  );

  return {
    founder,
    user: {
      id: userId,
      name: founder.founderName,
      email: fakeFounderEmail(slug),
      emailVerified: true,
    },
    workspace: {
      id: workspaceId,
      name: `Fake · ${founder.company}`,
      slug: fakeWorkspaceSlug(slug),
      plan: "free",
    },
    member: { workspaceId, userId, role: "owner" },
    context: {
      workspaceId,
      product: founder.product,
      audience: founder.audience,
      competitors: [...founder.competitors],
      topics: [...founder.topics],
      website: founder.website,
      communities: [...founder.communities],
      market: founder.market,
      updatedAt: new Date(SEED_AT_FIX),
    },
    run: {
      id: runId,
      workspaceId,
      kind: "scheduled" as const,
      status: "done" as const,
      read: 12,
      relevant: 4,
      picked: 2,
      costUsd: "0.000000",
      capped: false,
      startedAt: new Date("2026-12-24T14:55:00.000Z"),
      finishedAt: new Date(SEED_AT),
      createdAt: new Date("2026-12-24T14:55:00.000Z"),
      updatedAt: new Date(SEED_AT),
    },
    threads: [
      {
        id: thread1Id,
        workspaceId,
        threadKey: `fake-${slug}-thread-1`,
        url: thread1Url,
        title: `Best ${founder.category} tool for a two-person dev team?`,
        source: "fixture",
        excerpt: `We're evaluating ${founder.category} options for ${founder.audience}. Comparing ${founder.competitors.slice(0, 2).join(" and ")}. Any recommendation for ${founder.topics[0]} without a sales call?`,
        mocked: true,
        postedAt: new Date("2026-12-24T13:00:00.000Z"),
        createdAt: new Date(SEED_AT),
      },
      {
        id: thread2Id,
        workspaceId,
        threadKey: `fake-${slug}-thread-2`,
        url: thread2Url,
        title: `How do you handle ${founder.topics[1]} in 2026?`,
        source: "fixture",
        excerpt: `Looking for a practical workflow for ${founder.topics[1]} at a small ${founder.market} team. We already tried spreadsheets and a docs page.`,
        mocked: true,
        postedAt: new Date("2026-12-24T12:30:00.000Z"),
        createdAt: new Date(SEED_AT),
      },
    ],
    picks: [
      {
        id: pick1Id,
        workspaceId,
        runId,
        threadId: thread1Id,
        rank: 1,
        score: 0.82,
        model: "five-signals/1.0.0",
        reason: `fit: matches ${founder.category}; intent: concrete tool request`,
        intent: "help",
        window: "live",
        createdAt: new Date(SEED_AT),
        gateDecision: "surface",
        gateReason: null,
        gateRule: "residual_judge",
        gateModel: "typesafeai-jev-1-14-0",
        gateRationale:
          "Decision judge chose surface [alreadyAnswered=0.100, liveOpening=0.450, founderCanAdd=0.800, concreteEvidence=0.700]",
      },
      {
        id: pick2Id,
        workspaceId,
        runId,
        threadId: thread2Id,
        rank: 2,
        score: 0.64,
        model: "five-signals/1.0.0",
        reason: `fit: ${founder.market}; intent: workflow question`,
        intent: "help",
        window: "live",
        createdAt: new Date(SEED_AT),
        gateDecision: "surface",
        gateReason: null,
        gateRule: "residual_judge",
        gateModel: "typesafeai-jev-1-14-0",
        gateRationale:
          "Decision judge chose surface [alreadyAnswered=0.100, liveOpening=0.800, founderCanAdd=0.800, concreteEvidence=0.700]",
      },
    ],
    decisions: [
      {
        id: decisionId,
        workspaceId,
        threadId: thread2Id,
        runId,
        action: "use",
        skipReason: null,
        replyText: null,
        draftHash: null,
        policyVersion: "abstention-gate/1",
        exemplarIds: [],
        receiptIds: [],
        modelRoute: "five-signals/1.0.0",
        editDiff: null,
        createdAt: new Date(SEED_AT),
        updatedAt: new Date(SEED_AT),
      },
    ],
    exemplars: [
      {
        id: deterministicUuid(`exemplar:${slug}:brief`),
        workspaceId,
        community: "reddit",
        threadId: exemplarThread1,
        permalink: briefPermalink,
        canonicalPermalink: briefPermalink,
        postedAt: new Date("2026-12-20T10:00:00.000Z"),
        excerpt: `${founder.company}: ${founder.briefWhy}`,
        judgment: "preferred" as const,
        why: founder.briefWhy,
        tags: ["devtools", founder.market],
        consent: { consentToStore: true as const, useForLearning: true },
        policyVersion: "abstention-gate/1",
        weakerExcerpt: `Generic list of ${founder.competitors.join(", ")}`,
        approvedDraftDiff: null,
        skipReason: null,
        targetStage: "brief" as const,
        status: "saved" as const,
        split: "train" as const,
        createdAt: new Date(SEED_AT),
      },
      {
        id: deterministicUuid(`exemplar:${slug}:gate`),
        workspaceId,
        community: "reddit",
        threadId: exemplarThread2,
        permalink: gatePermalink,
        canonicalPermalink: gatePermalink,
        postedAt: new Date("2026-12-20T11:00:00.000Z"),
        excerpt: "",
        judgment: "no_reply" as const,
        why: founder.gateWhy,
        tags: ["gate", founder.market],
        consent: { consentToStore: true as const, useForLearning: true },
        policyVersion: "abstention-gate/1",
        weakerExcerpt: null,
        approvedDraftDiff: null,
        skipReason: "already-answered" as const,
        targetStage: "gate" as const,
        status: "saved" as const,
        split: "train" as const,
        createdAt: new Date(SEED_AT),
      },
    ],
  };
}

export function buildFakeWorkspacePlans(): FakeWorkspacePlan[] {
  return FAKE_FOUNDERS.map(buildFakeWorkspacePlan);
}
