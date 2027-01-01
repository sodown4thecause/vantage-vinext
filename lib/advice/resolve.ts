import { ownerOf } from "./sources";
import type { Claim, LivePosition, Stance, Tier } from "./types";

/** A platform document outweighs research, research a case study, a case study a practitioner. */
export const TIER_WEIGHT: Record<Tier, number> = { 1: 4, 2: 3, 3: 2, 4: 1 };
/** By age in days. Older than the last step only a platform document still votes. */
const RECENCY: readonly (readonly [days: number, weight: number])[] = [[183, 1], [365, 0.8], [730, 0.5]];
/** Undated pages, and old platform documents. */
const LOWEST_RECENCY = 0.5;
/** A position is still shown, marked stale, this long after its review date. */
export const GRACE_DAYS = 14;

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export const isExpired = (reviewBy: string, today: string) => addDays(reviewBy, GRACE_DAYS) < today;

export type Side = { stance: Stance; claims: Claim[]; weight: number };
export type Resolved = {
  outcome: "settled" | "contested";
  stance: Stance;
  /** The claims the position rests on: the winners, or every side when contested. */
  claims: Claim[];
  sides: Side[];
  bestTier: Tier;
  /** Independent domains agreeing; for a disagreement, on the leading side. */
  domains: number;
  newestEvidence: string | null;
};
export type Resolution = { outcome: "none" } | Resolved;

const effective = (claim: Claim) => claim.publishedAt ?? claim.seenAt;

function ageDays(claim: Claim, today: string): number {
  return (Date.parse(today) - Date.parse(effective(claim))) / 86_400_000;
}

function weight(claim: Claim, today: string): number {
  const age = ageDays(claim, today);
  const recency = claim.publishedAt ? RECENCY.find(([days]) => age <= days)?.[1] ?? LOWEST_RECENCY : LOWEST_RECENCY;
  return TIER_WEIGHT[claim.tier] * recency;
}

const newer = (a: Claim, b: Claim) =>
  effective(b).localeCompare(effective(a)) || b.seenAt.localeCompare(a.seenAt) || a.tier - b.tier || a.id.localeCompare(b.id);

/** One vote per independent domain: its newest claim that is still young enough. */
function votes(claims: readonly Claim[], today: string): Claim[] {
  const oldest = RECENCY[RECENCY.length - 1]![0];
  const latest = new Map<string, Claim>();
  for (const claim of claims) {
    if (claim.tier !== 1 && ageDays(claim, today) > oldest) continue;
    const owner = ownerOf(claim.domain);
    const current = latest.get(owner);
    if (!current || newer(claim, current) < 0) latest.set(owner, claim);
  }
  return [...latest.values()];
}

/**
 * Settled: one stance has two independent domains or a platform document, and
 * at least twice the weight of the next. Contested: two or more voices without
 * that lead. None: too thin to say anything.
 */
export function resolve(claims: readonly Claim[], today: string, topic: { platformRule?: boolean }): Resolution {
  let voting = votes(claims, today);
  // On its own rules and behaviour the platform is the authority.
  if (topic.platformRule && voting.some((claim) => claim.tier === 1)) voting = voting.filter((claim) => claim.tier === 1);
  if (voting.length < 2 && !voting.some((claim) => claim.tier === 1)) return { outcome: "none" };

  const sides: Side[] = [];
  for (const claim of voting) {
    let side = sides.find((item) => item.stance === claim.stance);
    if (!side) sides.push((side = { stance: claim.stance, claims: [], weight: 0 }));
    side.claims.push(claim);
    side.weight += weight(claim, today);
  }
  sides.sort((a, b) => b.weight - a.weight || b.claims.length - a.claims.length || a.stance.localeCompare(b.stance));
  const [top, next] = sides as [Side, Side?];
  const settled =
    (top.claims.length >= 2 || top.claims.some((claim) => claim.tier === 1)) && top.weight >= 2 * (next?.weight ?? 0);
  const used = settled ? top.claims : voting;
  return {
    outcome: settled ? "settled" : "contested",
    stance: settled ? top.stance : "depends",
    claims: used,
    sides: settled ? [top] : sides,
    bestTier: Math.min(...used.map((claim) => claim.tier)) as Tier,
    domains: top.claims.length,
    newestEvidence: used.flatMap((claim) => claim.publishedAt ?? []).sort().at(-1) ?? null,
  };
}

export type PublishPlan = "publish" | "extend" | "expire" | "keep";

/**
 * A stance can only flip to a new verdict when the new evidence is settled:
 * anything less resolves to "contested" above, never to the other side.
 */
export function planPublish(next: Resolution, live: LivePosition | null, today: string, held?: ReadonlySet<string>): PublishPlan {
  if (next.outcome === "none") {
    // Too thin to replace it, but it may not go on citing a claim that was removed.
    const lost = held && live?.claimIds.some((id) => !held.has(id));
    return live && (lost || isExpired(live.reviewBy, today)) ? "expire" : "keep";
  }
  const ids = next.claims.map((claim) => claim.id).sort().join();
  return live && live.stance === next.stance && live.status === next.outcome && [...live.claimIds].sort().join() === ids
    // A source can be re-dated or re-ranked while its claim stays the same.
    && live.bestTier === next.bestTier && live.newestEvidence === next.newestEvidence
    ? "extend"
    : "publish";
}
