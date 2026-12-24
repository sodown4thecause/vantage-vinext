import type { RankedConversation } from "@/lib/agents/types";
import { canonicalUrl } from "@/lib/collectors/firecrawl-forum-sweep";
import { compareRanked, type FiveSignalScore } from "@/lib/scoring/five-signals";

/**
 * Queue planning (issue #85): turn scored conversations into the list a human
 * actually works through.
 *
 * Pure and clock-injected. No I/O, no model calls, no provider spend. The rules
 * it enforces, all of them testable:
 *
 * - One item per thread. Permalink shapes (old.reddit, `?context=`, tracking
 *   parameters, trailing slash, a different slug for the same post id) collapse
 *   to one key, so a replayed scan cannot queue the same thread twice.
 * - Real timestamps only. A post date the index did not supply, or one that
 *   does not parse, is isolated as `unknown_timestamp` — it is never treated as
 *   "fresh", and never silently dropped.
 * - Two windows, not one. `live` is the last few hours/days, `archival` is the
 *   long tail; anything older is `stale` and isolated.
 * - Help and comparison intent rank first, because those are threads a grounded
 *   answer can win. A `.slice(max)` cap, never a promise of N results.
 */

export type QueueWindow = "live" | "archival";
export type IntentClass = "help" | "comparison" | "other";

export type IsolatedReason =
  | "duplicate"
  | "invalid_url"
  | "stale"
  | "unknown_timestamp";

export type QueueItem = {
  url: string;
  title: string;
  postedAt: string;
  window: QueueWindow;
  intent: IntentClass;
  score: FiveSignalScore;
  provider: string;
  mocked: boolean;
  /** Short excerpt only; full copies of other people's posts are not kept. */
  excerpt: string;
};

export type IsolatedEntry = {
  url: string;
  reason: IsolatedReason;
  detail?: string;
};

export type QueuePlan = {
  items: QueueItem[];
  isolated: IsolatedEntry[];
  /** Conversations considered (unique threads, before windowing). */
  read: number;
  /** Extra copies of a thread that collapsed into an existing item. */
  duplicates: number;
  live: number;
  archival: number;
  /** True when the cap trimmed the queue; the run reports what it kept. */
  capped: boolean;
};

export type QueueOptions = {
  liveHours: number;
  archivalDays: number;
  maxItems: number;
  now: number;
};

const COMPARISON = /\b(?:vs\.?|versus|alternatives?\s+to|instead\s+of|better\s+than|compare|comparison|switching\s+from)\b/i;
const HELP = /\b(?:looking\s+for|recommend(?:ation|ations)?|anyone\s+(?:using|tried|know)|how\s+(?:do|to|would)|what\s+do\s+you\s+use|which\s+\w+|help)\b|\?/i;

export function classifyIntent(text: string): IntentClass {
  if (COMPARISON.test(text)) return "comparison";
  if (HELP.test(text)) return "help";
  return "other";
}

/**
 * The dedupe key for a thread. Reddit permalinks are keyed on the host family
 * plus the post id segment, because the slug, subdomain and comment anchor all
 * vary between search results for the same thread. Everything else keys on the
 * host plus the exact path and query: only the hostname is case-insensitive, so
 * a case-sensitive path or query value stays a distinct thread.
 */
export function threadKey(rawUrl: string): string | undefined {
  const canonical = canonicalUrl(rawUrl);
  if (!canonical) return undefined;
  const url = new URL(canonical);
  const host = url.hostname.toLowerCase().replace(/^(?:www|old|new|i|m)\./, "");
  if (/(?:^|\.)reddit\.com$/.test(host)) {
    const match = /^(\/[^/]+\/comments\/[A-Za-z0-9]+)/.exec(url.pathname);
    if (match) return `reddit:${match[1]!.toLowerCase()}`;
    return `reddit:${url.pathname.replace(/\/+$/, "").toLowerCase()}`;
  }
  return `${host}${url.pathname.replace(/\/+$/, "")}${url.search}`;
}

/** The URL a queue item shows: canonical form, dedupe key aside. */
export function queueUrl(rawUrl: string): string {
  return canonicalUrl(rawUrl)!;
}

function intentRank(intent: IntentClass): number {
  return intent === "help" || intent === "comparison" ? 0 : 1;
}

export function planQueue(
  ranked: RankedConversation[],
  options: QueueOptions,
): QueuePlan {
  const liveCutoff = options.now - options.liveHours * 3_600_000;
  const archivalCutoff = options.now - options.archivalDays * 86_400_000;

  const latestAllowed = options.now + 3_600_000;
  const byKey = new Map<string, RankedConversation[]>();
  const isolated: IsolatedEntry[] = [];

  // Group first, decide second: a stale or undated copy must not reserve the
  // thread and hide a valid copy of the same thread that arrives beside it.
  for (const row of ranked) {
    const key = threadKey(row.conversation.url);
    if (!key) {
      isolated.push({ url: row.conversation.url, reason: "invalid_url" });
      continue;
    }
    const bucket = byKey.get(key);
    if (bucket) bucket.push(row);
    else byKey.set(key, [row]);
  }

  const candidates: Array<{ item: QueueItem; draftable: boolean }> = [];
  let duplicates = 0;

  for (const [key, rows] of byKey) {
    // Index-aware, because two copies of a thread can be the same object after
    // a replayed scan: identity is not what distinguishes the kept copy.
    const dated = rows
      .map((row, idx) => ({ row, idx, posted: Date.parse(row.conversation.postedAt ?? "") }))
      .filter((entry) => !Number.isNaN(entry.posted) && entry.posted <= latestAllowed)
      .sort((a, b) => b.posted - a.posted);

    // Prefer a live copy, then the newest archival one.
    const chosen = dated.find((entry) => entry.posted >= liveCutoff) ?? dated[0];

    for (let idx = 0; idx < rows.length; idx += 1) {
      if (!chosen || idx === chosen.idx) continue;
      duplicates += 1;
      isolated.push({ url: rows[idx]!.conversation.url, reason: "duplicate", detail: key });
    }

    if (!chosen) {
      // Nothing dated in this group: one entry per copy, explained by the cause.
      const reason: IsolatedReason = rows.some((row) => {
        const posted = Date.parse(row.conversation.postedAt ?? "");
        return !Number.isNaN(posted);
      })
        ? "stale"
        : "unknown_timestamp";
      for (const row of rows) {
        isolated.push({
          url: row.conversation.url,
          reason,
          detail: row.conversation.postedAt ?? "missing",
        });
      }
      continue;
    }

    if (chosen.posted < archivalCutoff) {
      isolated.push({
        url: chosen.row.conversation.url,
        reason: "stale",
        detail: new Date(chosen.posted).toISOString(),
      });
      continue;
    }

    candidates.push({
      item: {
        url: queueUrl(chosen.row.conversation.url),
        title: chosen.row.conversation.title,
        postedAt: new Date(chosen.posted).toISOString(),
        window: chosen.posted >= liveCutoff ? "live" : "archival",
        intent: classifyIntent(
          `${chosen.row.conversation.title}\n${chosen.row.conversation.text}`,
        ),
        score: chosen.row.score,
        provider: chosen.row.conversation.provenance.provider,
        mocked: chosen.row.conversation.provenance.mocked,
        // Author handles are not kept; the X collector prefixes one to the text.
        excerpt: (chosen.row.conversation.provenance.sourceType === "x"
          ? chosen.row.conversation.text.replace(/^@\w+\n+/, "")
          : chosen.row.conversation.text).slice(0, 500),
      },
      draftable: chosen.row.score.draftable,
    });
  }

  candidates.sort((a, b) => {
    const windowA = a.item.window === "live" ? 0 : 1;
    const windowB = b.item.window === "live" ? 0 : 1;
    if (windowA !== windowB) return windowA - windowB;
    if (a.draftable !== b.draftable) return a.draftable ? -1 : 1;
    const intentA = intentRank(a.item.intent);
    const intentB = intentRank(b.item.intent);
    if (intentA !== intentB) return intentA - intentB;
    return compareRanked(
      { conversation: toConversation(a.item), score: a.item.score },
      { conversation: toConversation(b.item), score: b.item.score },
    );
  });

  const kept = candidates.slice(0, options.maxItems).map((c) => c.item);
  const live = kept.filter((item) => item.window === "live").length;

  return {
    items: kept,
    isolated,
    read: byKey.size,
    duplicates,
    live,
    archival: kept.length - live,
    capped: candidates.length > kept.length,
  };
}

/** Minimal conversation view for `compareRanked` (it only reads url/postedAt/title/text). */
function toConversation(item: QueueItem) {
  return {
    url: item.url,
    title: item.title,
    text: item.title,
    postedAt: item.postedAt,
    provenance: { provider: item.provider, sourceType: "web_search" as const, mocked: item.mocked },
  };
}
