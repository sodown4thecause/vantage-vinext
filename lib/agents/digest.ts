import type { RankedConversation } from "@/lib/agents/types";
import { compareRanked } from "@/lib/scoring/five-signals";

/**
 * Morning-digest pure core (digest window + no-link reply policy). The
 * `MorningDigestAgent` DO supplies ranked rows from the scorer handoff; the
 * window is applied to conversation `postedAt`, not accepted as a label.
 *
 * Draft policy: every attached draft must be KB-grounded and may contain a
 * link only when `linkRequested` is true. A link-bearing draft for a thread
 * that did not ask for one is dropped — the drafting tool must clean it up.
 */
export type DigestSpec = {
  type: "DigestCard";
  props: {
    title: string;
    windowStart: string;
    windowEnd: string;
    threadCount: number;
    replyPolicy: "expert-first";
  };
  children: ThreadCardSpec[];
};

export type ThreadCardSpec = {
  type: "ThreadCard";
  props: {
    url: string;
    title: string;
    sourceType: string;
    provider: string;
    overall: number;
    draftable: boolean;
    signals: Record<string, number>;
    rationale: string[];
    /** Present only when a grounded, link-policy-compliant draft exists. */
    draft?: { reply: string; citations: string[] };
  };
};

export type GroundedDraft = {
  url: string;
  reply: string;
  /** Required: ungrounded drafts are dropped, never shipped. */
  citations: string[];
  /** True only when the thread explicitly asked for a link. */
  linkRequested?: boolean;
};

export type DigestInput = {
  ranked: RankedConversation[];
  windowStart: string;
  windowEnd: string;
  /** Optional KB-grounded drafts keyed by thread URL. */
  drafts?: GroundedDraft[];
  maxItems?: number;
  title?: string;
};

export type MorningDigest = {
  spec: DigestSpec;
  text: string;
  /** Dropped drafts with a short policy reason, for observability. */
  droppedDrafts: string[];
};

function parseRequiredIso(value: string, field: string): number {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) throw new RangeError(`${field} must be an ISO timestamp.`);
  return parsed;
}

/** Start-inclusive, end-exclusive ISO window. */
export function postedWithinWindow(row: RankedConversation, windowStartMs: number, windowEndMs: number): boolean {
  const postedAt = row.conversation.postedAt;
  if (!postedAt) return false; // cannot prove a row belongs to the window
  const posted = Date.parse(postedAt);
  return !Number.isNaN(posted) && posted >= windowStartMs && posted < windowEndMs;
}

const LINK_URL_PATTERN = /(?:https?:\/\/|www\.)\S+/i;
const MARKDOWN_LINK_PATTERN = /\[[^\]]+\]\s*(?:\([^)]*\)|\[[^\]]*\])/;
const HTML_LINK_PATTERN = /<a\s[^>]*href\s*=/i;

export function draftContainsLink(reply: string): boolean {
  return LINK_URL_PATTERN.test(reply)
    || MARKDOWN_LINK_PATTERN.test(reply)
    || HTML_LINK_PATTERN.test(reply);
}

export function buildMorningDigest(input: DigestInput): MorningDigest {
  const windowStartMs = parseRequiredIso(input.windowStart, "windowStart");
  const windowEndMs = parseRequiredIso(input.windowEnd, "windowEnd");
  if (windowStartMs >= windowEndMs) {
    throw new RangeError("windowEnd must be after windowStart.");
  }
  const inWindow = input.ranked
    .filter(row => postedWithinWindow(row, windowStartMs, windowEndMs))
    .sort(compareRanked);
  const top = inWindow.slice(0, Math.max(1, input.maxItems ?? 10));

  const draftsByUrl = new Map<string, GroundedDraft>();
  const droppedDrafts: string[] = [];
  for (const draft of input.drafts ?? []) {
    if (!draft.citations.length) {
      droppedDrafts.push(draft.url);
      continue;
    }
    if (!draft.linkRequested && draftContainsLink(draft.reply)) {
      droppedDrafts.push(draft.url); // no-link default is enforced, not converted
      continue;
    }
    draftsByUrl.set(draft.url, draft);
  }

  const children: ThreadCardSpec[] = top.map(row => {
    const draft = draftsByUrl.get(row.conversation.url);
    return {
      type: "ThreadCard" as const,
      props: {
        url: row.conversation.url,
        title: row.conversation.title,
        sourceType: row.conversation.provenance.sourceType,
        provider: row.conversation.provenance.provider,
        overall: row.score.overall,
        draftable: row.score.draftable,
        signals: Object.fromEntries(
          Object.entries(row.score.signals).map(([name, signal]) => [name, signal.score]),
        ),
        rationale: Object.values(row.score.signals).map(signal => signal.rationale),
        ...(draft ? { draft: { reply: draft.reply, citations: draft.citations } } : {}),
      },
    };
  });

  const draftableCount = top.filter(row => row.score.draftable).length;
  const text = top.length
    ? `${top.length} conversations from ${input.windowStart} to ${input.windowEnd} are worth a look `
      + `(${draftableCount} winnable by an expert answer), `
      + `${children.filter(card => card.props.draft).length} grounded drafts ready. `
      + `Top: ${top[0]!.conversation.title}`
    : `No ranked conversations in ${input.windowStart} to ${input.windowEnd}.`;

  return {
    spec: {
      type: "DigestCard",
      props: {
        title: input.title ?? "Morning digest",
        windowStart: input.windowStart,
        windowEnd: input.windowEnd,
        threadCount: children.length,
        replyPolicy: "expert-first",
      },
      children,
    },
    text,
    droppedDrafts,
  };
}
