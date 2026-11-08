import type { RankedConversation } from "@/lib/agents/types";
import { compareRanked } from "@/lib/scoring/five-signals";

/**
 * Morning digest builder — the pure core of `MorningDigestAgent`
 * (ADR Section 1, issue #7). Produces the digest as a json-render-shaped
 * component spec (DigestCard + ThreadCard children, the GTM/Content lane
 * catalog families from ADR Section 9) plus a plain-text summary.
 *
 * Skeleton scope: NO email wiring (NotificationsAgent/Liam owns delivery),
 * no model calls. Grounded drafts arrive via the injected `drafts` input —
 * the KB-grounded drafting tool plugs in here in a later slice. Drafts
 * without KB citations are dropped, not shipped: the reply policy is
 * expert-first, never promotional, and a link appears only when the asker
 * explicitly requested one.
 *
 * The spec is a plain component tree. The renderer slice maps these types
 * into vercel-labs/json-render's `defineCatalog` (and from there to
 * `@json-render/react-email` for the email rendering); this slice does not
 * pin the renderer package.
 */

export type DigestSpec = {
  type: "DigestCard";
  props: {
    title: string;
    windowStart: string;
    windowEnd: string;
    threadCount: number;
    /** Always "expert-first": the scorer and digest rank draftability. */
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
    /** Present only when a KB-grounded draft with citations exists. */
    draft?: { reply: string; citations: string[] };
  };
};

export type GroundedDraft = {
  url: string;
  reply: string;
  /** Knowledge-base citation URLs/ids. Required: ungrounded drafts are dropped. */
  citations: string[];
  /** True only when the thread explicitly asked for a link (reply policy). */
  linkRequested?: boolean;
};

export type DigestInput = {
  ranked: RankedConversation[];
  windowStart: string;
  windowEnd: string;
  /** Optional KB-grounded drafts keyed by thread URL. */
  drafts?: GroundedDraft[];
  /** Max threads in the digest; default 10. */
  maxItems?: number;
  /** Digest title; defaults to "Morning digest". */
  title?: string;
};

export type MorningDigest = {
  spec: DigestSpec;
  /** Short plain-text summary for chat/inbox surfaces. */
  text: string;
  /** Drafts dropped for missing citations, for observability. */
  droppedDrafts: string[];
};

export function buildMorningDigest(input: DigestInput): MorningDigest {
  const maxItems = Math.max(1, input.maxItems ?? 10);
  const top = [...input.ranked].sort(compareRanked).slice(0, maxItems);

  const draftsByUrl = new Map<string, GroundedDraft>();
  const droppedDrafts: string[] = [];
  for (const draft of input.drafts ?? []) {
    if (!draft.citations.length) {
      droppedDrafts.push(draft.url); // no invention: ungrounded drafts never ship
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
        rationale: Object.values(row.score.signals).map(s => s.rationale),
        ...(draft
          ? { draft: { reply: draft.reply, citations: draft.citations } }
          : {}),
      },
    };
  });

  const draftableCount = top.filter(r => r.score.draftable).length;
  const text = top.length
    ? `${top.length} conversations worth a look (${draftableCount} winnable by an expert answer), ` +
      `${children.filter(c => c.props.draft).length} grounded drafts ready. Top: ${top[0]!.conversation.title}`
    : "No new ranked conversations in this digest window.";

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
