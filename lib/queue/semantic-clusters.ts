import {
  constraintsCompatible,
  groupProblemThreads,
  type ProblemConstraints,
  type ProblemGroup,
  type ProblemGroupOptions,
  type ProblemGroupOutcome,
  type ProblemGroupPlan,
  type ProblemThread,
  type ProblemThreadInput,
} from "@/lib/queue/problem-groups";

/**
 * Semantic clustering extension over the deterministic problem grouping (#150).
 *
 * Pure except for the injected `embed` callable: no network/model calls, no
 * clock reads, no workspace leakage. Pairwise similarities are O(n²) time and
 * memory, and input is capped at MAX_SEMANTIC_GROUPS (200) so the agglomerative
 * loop stays bounded (worst case O(n³) at the cap).
 */

export const DEFAULT_SEMANTIC_THRESHOLD = 0.58;
export const MAX_EMBEDDING_TEXT_CHARS = 1_200;
export const MAX_SEMANTIC_GROUPS = 200;

const MAX_TOPIC_LINE_CHARS = 300;
const MAX_CONSTRAINT_LINE_CHARS = 400;

export type SemanticEmbedFn = (texts: string[]) => Promise<number[][]>;

export type SemanticClusterDeps = {
  embed: SemanticEmbedFn;
  /** Cosine threshold for average-linkage HAC; default 0.58. */
  threshold?: number;
};

export type SemanticProblemGroup = ProblemGroup & {
  /** Original deterministic group ids merged into this group (sorted). */
  semanticMergedFrom?: string[];
};

export type SemanticClusterStatus = {
  /** True when embeddings were used (or no merge was needed for <= 1 group). */
  applied: boolean;
  /** True when semantic clustering was skipped after an explicit failure. */
  degraded: boolean;
  degradedReason?: string;
  threshold: number;
  groupsBefore: number;
  groupsAfter: number;
  /** Groups considered by the HAC step (may be capped at MAX_SEMANTIC_GROUPS). */
  consideredGroups: number;
  inputCapped: boolean;
  /** Clusters that merged two or more deterministic groups. */
  mergedClusterCount: number;
};

export type SemanticClusterPlan = Omit<ProblemGroupPlan, "groups"> & {
  groups: SemanticProblemGroup[];
  semantic: SemanticClusterStatus;
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function fnv1aHex(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function mergeConstraintsList(
  groups: ProblemGroup[],
): ProblemConstraints {
  const merge = (pick: (constraints: ProblemConstraints) => string[]) =>
    [...new Set(groups.flatMap((group) => pick(group.constraints)))].sort();
  return {
    versions: merge((constraints) => constraints.versions),
    errors: merge((constraints) => constraints.errors),
    environments: merge((constraints) => constraints.environments),
  };
}

function constraintTokens(constraints: ProblemConstraints): string {
  return [...constraints.versions, ...constraints.errors, ...constraints.environments]
    .sort()
    .join(" ");
}

/**
 * Bounded embedding text: title + shared topics + constraints only. No message
 * bodies, secrets or provider metadata leave the module boundary.
 */
export function buildSemanticEmbeddingText(group: ProblemGroup): string {
  const topics = [...new Set(group.sharedTopics)].sort().join(", ");
  const topicLine = `Topics: ${topics}`.slice(0, MAX_TOPIC_LINE_CHARS);
  const constraints = constraintTokens(group.constraints) || "none";
  const constraintLine = `Constraints: ${constraints}`.slice(
    0,
    MAX_CONSTRAINT_LINE_CHARS,
  );
  const tail = `\n${topicLine}\n${constraintLine}`;
  const titleBudget = Math.max(0, MAX_EMBEDDING_TEXT_CHARS - tail.length);
  const title = group.title.trim().replace(/\s+/g, " ").slice(0, titleBudget);
  return `${title}${tail}`.slice(0, MAX_EMBEDDING_TEXT_CHARS).trim();
}

function validateEmbeddingVectors(vectors: unknown, expected: number): string | null {
  if (!Array.isArray(vectors) || vectors.length !== expected) {
    return "embedding_invalid_response";
  }
  let dimensions: number | undefined;
  for (const row of vectors) {
    if (!Array.isArray(row) || row.length === 0) {
      return "embedding_invalid_response";
    }
    if (dimensions === undefined) dimensions = row.length;
    else if (row.length !== dimensions) return "embedding_invalid_response";
    let normSqr = 0;
    for (const value of row) {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return "embedding_invalid_response";
      }
      normSqr += value * value;
    }
    if (normSqr <= 0) return "embedding_invalid_response";
  }
  return null;
}

function normalizeVector(vector: number[]): number[] {
  let normSqr = 0;
  for (const value of vector) normSqr += value * value;
  const norm = Math.sqrt(normSqr);
  return vector.map((value) => value / norm);
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) dot += a[i]! * b[i]!;
  return Math.max(-1, Math.min(1, dot));
}

type ClusterState = {
  id: number;
  /** Indices into the considered-groups array. */
  members: number[];
  size: number;
  memberIds: string[];
};

function pairKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function clusterPairTieKey(a: ClusterState, b: ClusterState): string {
  const first = a.memberIds.join("\u0001");
  const second = b.memberIds.join("\u0001");
  return compareText(first, second) <= 0
    ? `${first}\u0000${second}`
    : `${second}\u0000${first}`;
}

/** Deterministic average-linkage agglomerative clustering with hard constraint veto. */
function agglomerate(
  groups: ProblemGroup[],
  vectors: number[][],
  threshold: number,
): ClusterState[] {
  const similarities = new Map<string, number>();
  const compatible = new Map<string, boolean>();

  for (let i = 0; i < groups.length; i += 1) {
    for (let j = i + 1; j < groups.length; j += 1) {
      const key = `${i}:${j}`;
      const isCompatible = constraintsCompatible(
        groups[i]!.constraints,
        groups[j]!.constraints,
      );
      compatible.set(key, isCompatible);
      similarities.set(
        key,
        isCompatible ? cosineSimilarity(vectors[i]!, vectors[j]!) : Number.NEGATIVE_INFINITY,
      );
    }
  }

  let clusters: ClusterState[] = groups.map((group, index) => ({
    id: index,
    members: [index],
    size: 1,
    memberIds: [group.id],
  }));
  let nextId = groups.length;

  while (clusters.length > 1) {
    let bestA = -1;
    let bestB = -1;
    let bestSimilarity = Number.NEGATIVE_INFINITY;
    let bestTieKey = "";

    for (let i = 0; i < clusters.length; i += 1) {
      for (let j = i + 1; j < clusters.length; j += 1) {
        const a = clusters[i]!;
        const b = clusters[j]!;
        const key = pairKey(a.id, b.id);
        if (!compatible.get(key)) continue;
        const similarity = similarities.get(key) ?? Number.NEGATIVE_INFINITY;
        if (similarity < threshold) continue;
        const tieKey = clusterPairTieKey(a, b);
        if (
          bestA === -1 ||
          similarity > bestSimilarity ||
          (similarity === bestSimilarity && compareText(tieKey, bestTieKey) < 0)
        ) {
          bestA = i;
          bestB = j;
          bestSimilarity = similarity;
          bestTieKey = tieKey;
        }
      }
    }

    if (bestA === -1) break;
    const left = clusters[bestA]!;
    const right = clusters[bestB]!;
    const merged: ClusterState = {
      id: nextId,
      members: [...left.members, ...right.members].sort((x, y) => x - y),
      size: left.size + right.size,
      memberIds: [...left.memberIds, ...right.memberIds].sort(compareText),
    };
    nextId += 1;

    for (const other of clusters) {
      if (other === left || other === right) continue;
      const leftKey = pairKey(left.id, other.id);
      const rightKey = pairKey(right.id, other.id);
      const mergedKey = pairKey(merged.id, other.id);
      const isCompatible =
        Boolean(compatible.get(leftKey)) && Boolean(compatible.get(rightKey));
      compatible.set(mergedKey, isCompatible);
      if (!isCompatible) {
        similarities.set(mergedKey, Number.NEGATIVE_INFINITY);
        continue;
      }
      // Average linkage: weighted average of the two cluster-to-other averages.
      const leftSim = similarities.get(leftKey) ?? Number.NEGATIVE_INFINITY;
      const rightSim = similarities.get(rightKey) ?? Number.NEGATIVE_INFINITY;
      const average = (leftSim * left.size + rightSim * right.size) / merged.size;
      similarities.set(mergedKey, average);
    }

    clusters = clusters.filter((cluster) => cluster !== left && cluster !== right);
    clusters.push(merged);
  }

  return clusters;
}

function buildThreadComparator() {
  return (a: ProblemThread, b: ProblemThread): number => {
    const aPosted = Date.parse(a.postedAt ?? "") || 0;
    const bPosted = Date.parse(b.postedAt ?? "") || 0;
    return compareText(a.url, b.url) || aPosted - bPosted || compareText(a.originalUrl, b.originalUrl);
  };
}

function mergeThreadGroups(
  memberGroups: ProblemGroup[],
  threshold: number,
): SemanticProblemGroup {
  const sortedMembers = [...memberGroups].sort((a, b) => compareText(a.id, b.id));
  const allThreads: ProblemThread[] = [];
  for (const group of sortedMembers) {
    if (group.lead) allThreads.push(group.lead);
    allThreads.push(...group.alternatives);
    // researchLinks are also part of alternatives in deterministic output;
    // add any missing ones defensively for externally constructed plans.
    for (const thread of group.researchLinks) {
      if (!allThreads.includes(thread)) allThreads.push(thread);
    }
  }

  const timestampDesc = (a: ProblemThread, b: ProblemThread) =>
    (Date.parse(b.postedAt ?? "") || 0) - (Date.parse(a.postedAt ?? "") || 0);
  const byUrl = buildThreadComparator();

  const eligible = allThreads
    .filter((thread) => thread.eligible)
    .sort(
      (a, b) =>
        b.usefulness - a.usefulness || timestampDesc(a, b) || compareText(a.url, b.url),
    );
  const lead = eligible[0] ?? null;
  const alternatives = allThreads
    .filter((thread) => thread !== lead)
    .sort(
      (a, b) =>
        Number(b.eligible) - Number(a.eligible) ||
        b.usefulness - a.usefulness ||
        timestampDesc(a, b) ||
        byUrl(a, b),
    );
  const researchLinks = allThreads
    .filter((thread) => thread.platformRule.researchOnly)
    .sort(byUrl);

  const independentSourceCount = sortedMembers.reduce(
    (sum, group) => sum + group.independentSourceCount,
    0,
  );
  const openIssues = Math.min(
    independentSourceCount,
    sortedMembers.reduce((sum, group) => sum + group.openIssues, 0),
  );
  const duplicateCopiesCollapsed = sortedMembers.reduce(
    (sum, group) => sum + group.duplicateCopiesCollapsed,
    0,
  );
  const bestUsefulness = allThreads.reduce(
    (best, thread) => Math.max(best, thread.usefulness),
    0,
  );
  const outcome: ProblemGroupOutcome = lead
    ? "lead"
    : researchLinks.length > 0
      ? "research"
      : "empty";

  const sharedSet = new Set(sortedMembers[0]?.sharedTopics ?? []);
  for (const group of sortedMembers.slice(1)) {
    const topics = new Set(group.sharedTopics);
    for (const topic of [...sharedSet]) {
      if (!topics.has(topic)) sharedSet.delete(topic);
    }
  }
  let sharedTopics = [...sharedSet].sort();
  if (sharedTopics.length === 0) {
    const union = new Set(sortedMembers.flatMap((group) => group.sharedTopics));
    sharedTopics = [...union].sort().slice(0, 5);
  }

  const memberIds = sortedMembers.map((group) => group.id).sort();
  const title = lead?.title ?? researchLinks[0]?.title ?? allThreads[0]?.title ?? "";
  const reason =
    `Semantic merge of ${sortedMembers.length} deterministic groups ` +
    `(average-linkage cosine >= ${threshold}); constraints compatible. ` +
    `Merged reasons: ${sortedMembers.map((group) => group.reason).join(" | ")}`;

  let emptyReason: string | undefined;
  if (outcome === "empty") {
    const reasons = [
      ...new Set(allThreads.flatMap((thread) => thread.ineligibleReasons)),
    ].sort();
    emptyReason = reasons.length
      ? `No eligible lead (${reasons.join(", ")}).`
      : "No eligible lead.";
  }

  return {
    id: `problem:${fnv1aHex(memberIds.join("\u0000"))}`,
    title,
    reason,
    outcome,
    independentSourceCount,
    openIssues,
    lead,
    alternatives,
    researchLinks,
    claimEvidence: "unverified_user_reports",
    sharedTopics,
    constraints: mergeConstraintsList(sortedMembers),
    bestUsefulness,
    duplicateCopiesCollapsed,
    ...(emptyReason ? { emptyReason } : {}),
    semanticMergedFrom: memberIds,
  };
}

function sortSemanticGroups(groups: SemanticProblemGroup[]): SemanticProblemGroup[] {
  const outcomeRank = (outcome: ProblemGroupOutcome) =>
    outcome === "lead" ? 0 : outcome === "research" ? 1 : 2;
  return [...groups].sort((a, b) => {
    const rankDiff = outcomeRank(a.outcome) - outcomeRank(b.outcome);
    if (rankDiff !== 0) return rankDiff;
    const usefulnessDiff =
      (b.lead?.usefulness ?? b.bestUsefulness) -
      (a.lead?.usefulness ?? a.bestUsefulness);
    if (usefulnessDiff !== 0) return usefulnessDiff;
    if (a.openIssues !== b.openIssues) return b.openIssues - a.openIssues;
    if (a.independentSourceCount !== b.independentSourceCount) {
      return b.independentSourceCount - a.independentSourceCount;
    }
    return compareText(a.id, b.id);
  });
}

function fallbackStatus(
  plan: ProblemGroupPlan,
  effectiveThreshold: number,
  reason: string,
  consideredGroups: number,
  inputCapped: boolean,
): SemanticClusterPlan {
  return {
    ...plan,
    groups: plan.groups,
    semantic: {
      applied: false,
      degraded: true,
      degradedReason: reason,
      threshold: effectiveThreshold,
      groupsBefore: plan.groups.length,
      groupsAfter: plan.groups.length,
      consideredGroups,
      inputCapped,
      mergedClusterCount: 0,
    },
  };
}

/**
 * Semantically merge deterministic problem groups with average-linkage HAC.
 * Never merges groups with incompatible constraints; preserves platform rules,
 * workspace scope and useful lead selection. On embedding failure returns the
 * original deterministic plan with `semantic.degraded = true`.
 */
export async function clusterProblemGroupsSemantically(
  plan: ProblemGroupPlan,
  deps: SemanticClusterDeps,
): Promise<SemanticClusterPlan> {
  const thresholdValid =
    deps.threshold === undefined ||
    (typeof deps.threshold === "number" && Number.isFinite(deps.threshold));
  const threshold =
    typeof deps.threshold === "number" && Number.isFinite(deps.threshold)
      ? deps.threshold
      : DEFAULT_SEMANTIC_THRESHOLD;
  const inputCapped = plan.groups.length > MAX_SEMANTIC_GROUPS;
  const considered = [...plan.groups]
    .sort((a, b) => compareText(a.id, b.id))
    .slice(0, MAX_SEMANTIC_GROUPS);

  if (!thresholdValid) {
    return fallbackStatus(
      plan,
      threshold,
      "invalid_threshold",
      considered.length,
      inputCapped,
    );
  }

  if (considered.length <= 1) {
    return {
      ...plan,
      groups: plan.groups,
      semantic: {
        applied: true,
        degraded: false,
        threshold,
        groupsBefore: plan.groups.length,
        groupsAfter: plan.groups.length,
        consideredGroups: considered.length,
        inputCapped,
        mergedClusterCount: 0,
      },
    };
  }

  const texts = considered.map((group) => buildSemanticEmbeddingText(group));
  let rawVectors: unknown;
  try {
    rawVectors = await deps.embed(texts);
  } catch {
    return fallbackStatus(
      plan,
      threshold,
      "embedding_call_failed",
      considered.length,
      inputCapped,
    );
  }

  const invalidReason = validateEmbeddingVectors(rawVectors, texts.length);
  if (invalidReason) {
    return fallbackStatus(plan, threshold, invalidReason, considered.length, inputCapped);
  }
  const vectors = (rawVectors as number[][]).map(normalizeVector);

  const clusters = agglomerate(considered, vectors, threshold);
  let mergedClusterCount = 0;
  const clusteredGroups: SemanticProblemGroup[] = clusters.map((cluster) => {
    if (cluster.members.length === 1) return considered[cluster.members[0]!]!;
    mergedClusterCount += 1;
    return mergeThreadGroups(
      cluster.members.map((index) => considered[index]!),
      threshold,
    );
  });

  // Any groups beyond the cap stay in the plan untouched.
  const consideredIds = new Set(considered.map((group) => group.id));
  const untouched = plan.groups.filter((group) => !consideredIds.has(group.id));
  const groups = sortSemanticGroups([...clusteredGroups, ...untouched]);

  return {
    ...plan,
    groups,
    stats: {
      ...plan.stats,
      groups: groups.length,
      leadGroups: groups.filter((group) => group.outcome === "lead").length,
      researchGroups: groups.filter((group) => group.outcome === "research").length,
      emptyGroups: groups.filter((group) => group.outcome === "empty").length,
    },
    semantic: {
      applied: true,
      degraded: false,
      threshold,
      groupsBefore: plan.groups.length,
      groupsAfter: groups.length,
      consideredGroups: considered.length,
      inputCapped,
      mergedClusterCount,
    },
  };
}

/** Run deterministic grouping, then semantic clustering, then apply maxGroups. */
export async function groupProblemThreadsSemantically(
  inputs: ProblemThreadInput[],
  options: ProblemGroupOptions,
  deps: SemanticClusterDeps,
): Promise<SemanticClusterPlan> {
  const { maxGroups, ...baseOptions } = options;
  const deterministic = groupProblemThreads(inputs, baseOptions);
  const clustered = await clusterProblemGroupsSemantically(deterministic, deps);
  if (maxGroups === undefined) return clustered;

  const groups = clustered.groups.slice(0, Math.max(0, maxGroups));
  return {
    ...clustered,
    groups,
    stats: {
      ...clustered.stats,
      groups: groups.length,
      leadGroups: groups.filter((group) => group.outcome === "lead").length,
      researchGroups: groups.filter((group) => group.outcome === "research").length,
      emptyGroups: groups.filter((group) => group.outcome === "empty").length,
    },
  };
}
