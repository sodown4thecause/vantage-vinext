import { and, desc, eq, notInArray, sql } from "drizzle-orm";

import type {
  ClusterCoherence,
  SynthesizedProblemCluster,
} from "@/lib/queue/cluster-synthesis";
import type { ClusterOpportunityResult } from "@/lib/queue/cluster-opportunity";
import type { CollectedConversation } from "@/lib/collectors/types";
import { getDb, hasDatabaseUrl } from "@/lib/db/client";
import { evidence } from "@/lib/db/schema";
import {
  analyzeProblemThreads,
  type ProblemPipelineDeps,
  type ProblemPipelineFilterOptions,
} from "@/lib/queue/problem-pipeline";
import {
  readProblemRuntimeEnv,
  resolveProblemRuntimeDeps,
} from "@/lib/queue/problem-runtime";
import { DEFAULT_MAX_FINDING_GROUPS } from "@/lib/queue/problem-finding";
import type {
  ProblemGroupOutcome,
  ProblemGroupStats,
  ProblemThreadInput,
} from "@/lib/queue/problem-groups";
import type { ProductProfile } from "@/lib/scoring/five-signals";
import { DEV_WORKSPACE_ID, memoryBackend } from "./access";

/**
 * Workspace-scoped problem findings service.
 *
 * Reads recent collected conversations for one workspace (a small fixture in
 * memory mode, bounded evidence rows in Neon) and runs the deterministic
 * problem-clustering pipeline. Optional embed/synthesize/decide seams are
 * injected by callers and tests; nothing here makes a live model call by
 * default.
 */

export const MAX_PROBLEM_EVIDENCE_ROWS = 100;
/** Per-group finding text returned to chat/workspace callers stays bounded. */
export const MAX_PROBLEM_GROUP_FINDING_CHARS = 1_000;

export type ProblemConversationLoader = (
  workspaceId: string,
) => Promise<CollectedConversation[]>;

export type ProblemEvidenceRow = {
  source: string;
  url: string | null;
  author: string | null;
  title: string;
  body: string;
  publishedAt: Date | string | null;
};

export type LoadProblemConversationsDeps = {
  loadConversations?: ProblemConversationLoader;
  now?: () => Date;
};

export type ProblemFindingsDeps = ProblemPipelineDeps &
  LoadProblemConversationsDeps & {
    profile?: ProductProfile;
  };

export type ProblemFindingSummaryOptions = {
  maxGroups?: number;
  now?: number;
  profile?: ProductProfile;
  maxAgeHours?: number;
  similarityThreshold?: number;
  filter?: ProblemPipelineFilterOptions;
};

export type ProblemGroupSummary = {
  id: string;
  title: string;
  outcome: ProblemGroupOutcome;
  finding: string;
  synthesis?: SynthesizedProblemCluster;
  coherence?: ClusterCoherence;
  opportunity?: ClusterOpportunityResult;
};

export type ProblemFindingSummary = {
  findings: string;
  groups: ProblemGroupSummary[];
  stats: ProblemGroupStats;
};

export function sourceTypeFromEvidence(
  source: string,
  url: string | null,
): "web_search" | "x" | "reddit" {
  const sourceText = (source ?? "").toLowerCase();
  let host = "";
  try {
    host = new URL(url ?? "").hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    host = "";
  }
  if (
    sourceText.includes("reddit") ||
    host === "reddit.com" ||
    host.endsWith(".reddit.com")
  ) {
    return "reddit";
  }
  if (
    sourceText === "x" ||
    sourceText.includes("twitter") ||
    host === "x.com" ||
    host.endsWith(".x.com") ||
    host === "twitter.com" ||
    host.endsWith(".twitter.com")
  ) {
    return "x";
  }
  return "web_search";
}

function isoPublishedAt(value: Date | string | null): string | undefined {
  if (value === null || value === undefined) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

const NON_CONVERSATION_SOURCE_PREFIXES = [
  "dataforseo:",
  "seo:",
  "geo:",
] as const;

const NON_CONVERSATION_SOURCES = new Set<string>([
  "docs",
  "doc",
  "documentation",
  "product-docs",
  "kb",
  "knowledge",
  "changelog",
  "pricing",
  "website",
  "note",
  "upload",
]);

const NON_CONVERSATION_SOURCE_LIST = [...NON_CONVERSATION_SOURCES];

/**
 * Exclude non-conversation evidence rows (such as DataForSEO observations or
 * first-party docs) before clustering community threads into recurring problems.
 */
export function isConversationEvidenceSource(source: string): boolean {
  const normalized = (source ?? "").trim().toLowerCase();
  if (!normalized) return false;
  if (NON_CONVERSATION_SOURCES.has(normalized)) return false;
  return !NON_CONVERSATION_SOURCE_PREFIXES.some((prefix) =>
    normalized.startsWith(prefix),
  );
}

/** Map one retained evidence row to a conversation with safe provenance only. */
export function mapEvidenceRowToConversation(
  row: ProblemEvidenceRow,
): CollectedConversation {
  const source = (row.source ?? "").trim();
  const url = row.url ?? "";
  const author = row.author?.trim();
  const postedAt = isoPublishedAt(row.publishedAt);
  return {
    url,
    title: row.title ?? "",
    text: row.body ?? "",
    ...(author ? { author } : {}),
    ...(postedAt ? { postedAt } : {}),
    provenance: {
      provider: source || "unknown",
      sourceType: sourceTypeFromEvidence(source, row.url),
      mocked: source.toLowerCase() === "fixture",
    },
  };
}

/** Filter and map evidence rows so only community conversations enter clustering. */
export function mapEvidenceRowsToConversations(
  rows: readonly ProblemEvidenceRow[],
): CollectedConversation[] {
  return rows
    .filter((row) => isConversationEvidenceSource(row.source))
    .map(mapEvidenceRowToConversation);
}

function memoryProblemConversations(nowMs: number): CollectedConversation[] {
  const at = (hoursAgo: number) =>
    new Date(nowMs - hoursAgo * 3_600_000).toISOString();
  const provenance = {
    provider: "fixture",
    sourceType: "web_search" as const,
    mocked: true,
  };
  return [
    {
      url: "https://www.reddit.com/r/stripe/comments/g1a2b3/webhook_signature_400/",
      title:
        "Stripe webhook signature validation returns 400 after rotating endpoint secret",
      text:
        "Stripe webhook signature validation returns HTTP 400 after rotating the endpoint secret on Node 18 in Linux production. Looking for recommendations.",
      author: "payments_dev",
      postedAt: at(3),
      provenance,
    },
    {
      url: "https://forum.example.com/t/stripe-webhook-signature-400",
      title:
        "Stripe webhook signature validation fails with 400 when endpoint secret changes",
      text:
        "Stripe webhook signature validation fails with HTTP 400 after the endpoint secret changes on Node 18 in Linux production. Looking for recommendations.",
      author: "billing_ops",
      postedAt: at(2),
      provenance,
    },
    {
      url: "https://news.ycombinator.com/item?id=42500101",
      title:
        "Ask HN: Stripe webhook signature validation returns 400 after secret rotation",
      text:
        "Stripe webhook signature validation returns HTTP 400 after rotating the endpoint secret on Node 18 in Linux production. Looking for recommendations.",
      author: "hn_payments",
      postedAt: at(1),
      provenance,
    },
    {
      url: "https://www.reddit.com/r/nextjs/comments/g2c4d5/build_oom_node20/",
      title: "Next.js build fails with JavaScript heap out of memory on Node 20",
      text:
        "Next.js build fails with JavaScript heap out of memory on Node 20 when running in Docker. Looking for recommendations.",
      author: "frontend_sam",
      postedAt: at(3),
      provenance,
    },
    {
      url: "https://forum.example.com/t/nextjs-build-heap-out-of-memory-node-20",
      title:
        "Next.js 14 build fails: JavaScript heap out of memory on Node 20 in Docker",
      text:
        "Next.js build fails with JavaScript heap out of memory on Node 20 in Docker during deploy. Looking for recommendations.",
      author: "build_ops",
      postedAt: at(2),
      provenance,
    },
  ];
}

/**
 * Load recent conversations for one workspace. An injected loader wins; memory
 * mode serves the dev fixture only for DEV_WORKSPACE_ID; otherwise bounded
 * evidence rows are read with an explicit workspace filter.
 */
export async function loadProblemConversations(
  workspaceId: string,
  deps: LoadProblemConversationsDeps = {},
): Promise<CollectedConversation[]> {
  if (deps.loadConversations) return deps.loadConversations(workspaceId);
  if (memoryBackend()) {
    if (workspaceId !== DEV_WORKSPACE_ID) return [];
    return memoryProblemConversations((deps.now?.() ?? new Date()).getTime());
  }
  if (!hasDatabaseUrl()) return [];

  const normalizedSource = sql`lower(trim(${evidence.source}))`;
  const rows = await getDb()
    .select({
      source: evidence.source,
      url: evidence.url,
      author: evidence.author,
      title: evidence.title,
      body: evidence.body,
      publishedAt: evidence.publishedAt,
    })
    .from(evidence)
    .where(
      and(
        eq(evidence.workspaceId, workspaceId),
        sql`${normalizedSource} <> ''`,
        sql`${normalizedSource} NOT LIKE 'dataforseo:%'`,
        sql`${normalizedSource} NOT LIKE 'seo:%'`,
        sql`${normalizedSource} NOT LIKE 'geo:%'`,
        notInArray(normalizedSource, NON_CONVERSATION_SOURCE_LIST),
      ),
    )
    .orderBy(desc(evidence.createdAt))
    .limit(MAX_PROBLEM_EVIDENCE_ROWS);
  return mapEvidenceRowsToConversations(rows);
}

/** Run the deterministic pipeline (plus any injected seams) for a workspace. */
export async function getProblemFindingSummary(
  workspaceId: string,
  options: ProblemFindingSummaryOptions = {},
  deps: ProblemFindingsDeps = {},
): Promise<ProblemFindingSummary> {
  const now = options.now ?? deps.now?.().getTime() ?? Date.now();
  const profile = options.profile ?? deps.profile ?? { keywords: [] };
  const maxGroups = options.maxGroups ?? DEFAULT_MAX_FINDING_GROUPS;
  const conversations = await loadProblemConversations(workspaceId, deps);
  const inputs: ProblemThreadInput[] = conversations.map((conversation) => ({
    workspaceId,
    conversation,
    resolution: "unknown",
  }));

  const analysis = await analyzeProblemThreads(
    inputs,
    {
      workspaceId,
      profile,
      now,
      maxGroups,
      finding: { maxChars: MAX_PROBLEM_GROUP_FINDING_CHARS },
      ...(options.maxAgeHours !== undefined
        ? { maxAgeHours: options.maxAgeHours }
        : {}),
      ...(options.similarityThreshold !== undefined
        ? { similarityThreshold: options.similarityThreshold }
        : {}),
      ...(options.filter ? { filter: options.filter } : {}),
    },
    resolveProblemRuntimeDeps(deps, await readProblemRuntimeEnv()),
  );

  return {
    findings: analysis.findings,
    groups: analysis.groups.map((result) => ({
      id: result.group.id,
      title: result.group.title,
      outcome: result.group.outcome,
      finding: result.finding,
      ...(result.synthesis ? { synthesis: result.synthesis } : {}),
      ...(result.coherence ? { coherence: result.coherence } : {}),
      ...(result.opportunity ? { opportunity: result.opportunity } : {}),
    })),
    stats: analysis.plan.stats,
  };
}
