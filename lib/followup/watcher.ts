import { canonicalizePermalink } from "@/lib/exemplars/types";
import { outcomeSignal } from "@/lib/ledger/types";
import {
  FOLLOW_UP_WINDOW_MS,
  type FollowUpCheck,
  type FollowUpNudge,
  type FollowUpObservation,
  type FollowUpReply,
  type FollowUpSignal,
  type FollowUpWatch,
  type FollowUpWatchStatus,
} from "./types";

export function followUpExpiresAt(postedAt: string): string {
  return new Date(Date.parse(postedAt) + FOLLOW_UP_WINDOW_MS).toISOString();
}

/** A handled watch stays handled; otherwise the window alone decides. */
export function followUpWatchStatus(
  watch: Pick<FollowUpWatch, "status" | "expiresAt">,
  now: number,
): FollowUpWatchStatus {
  if (watch.status === "handled") return "handled";
  return now >= Date.parse(watch.expiresAt) ? "expired" : "active";
}

/**
 * shortcut: keyword heuristics over reply text, not a trained classifier.
 * One label per reply, most actionable wording first. Upgrade when exemplar
 * feedback (issue #89) has enough real founder-judged follow-ups to train on.
 */
const NEGATION = String.raw`\b(?:not|never|cannot|(?:do|does|did|is|are|was|were|has|have|had|ca|could|should|would|wo)n['’]?t)\b`;
/** "still doesn't work", "is not fixed", "the problem persists". */
const BROKEN = new RegExp(String.raw`
  ${NEGATION}\s+(?:\w+\s+){0,3}?(?:work|works|worked|working|fix|fixed|solve|solves|solved|resolve|resolves|resolved|run|runs|build|compile|start|connect|load|function)\b
  |\b(?:still|again)\s+(?:\w+\s+){0,3}?(?:fail|fails|failed|failing|broken|breaks|crash|crashes|hangs|throws?|errors?)\b
  |\b(?:issue|problem|bug|error)s?\s+(?:is\s+|was\s+|are\s+)?(?:still|remains?|persists?)\b
`.replace(/\s+/g, ""));
/** Pushback against a technical claim. */
const DISAGREEMENT = /\b(?:wrong|incorrect|inaccurate|misleading|untrue|outdated|obsolete|deprecated|error in your|bug in your|nit:|nits:|correction:|not (?:quite|exactly|entirely|accurate|correct|right|true|the case)|isn['’]?t (?:right|correct|true|accurate)|not how|nope|i (?:respectfully |politely |strongly |totally )?disagree|i don['’]?t (?:agree|think)|don['’]?t agree|bad advice|reconsider)\b/;
/** OP confirming the fix worked; thanks alone never qualify. */
const FIX_CONFIRMED = /\b(?:(?:that|this|it|everything|your (?:fix|answer|reply|suggestion|patch|advice|code|solution))(?: now)? (?:works?|worked|fixed it|did the trick|solved it|resolved it)|works (?:now|again|for me|like a charm|perfectly|fine|as expected|as advertised)|working (?:now|again|fine|as expected)|(?:is|was) (?:now )?(?:fixed|solved|resolved)|confirm(?:ed|s)?\b[^.!?]{0,25}\b(?:works?|working|fixed|solved|resolved|good|fine)\b|no longer (?:fails|crashes|errors|hangs|broken)|good to go|sorted)\b/;
const THANKS = /\b(?:thanks|thank you|thx|ty|appreciate(?:d|\s+(?:it|you|the|your|this|all))?|grateful)\b/;
const QUESTION = /\?(?=\s|$|["'”’)\]`])/;

/**
 * Quoted parent text and code are not the author's own words, so they never
 * signal. Exported so the outcome labeller sees the same cleaned text as the
 * regex watcher.
 */
export function signalText(body: string): string {
  return body
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .split(/\r?\n/)
    .filter(line => !/^\s*>/.test(line))
    .join(" ")
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/** Only the thread itself and replies to the registered reply are "that exact thread". */
export function inScopeFollowUpReply(
  watch: FollowUpWatch,
  reply: FollowUpReply,
  postedAt: number,
  now: number,
): boolean {
  const createdAt = Date.parse(reply.createdAt);
  if (createdAt < postedAt || createdAt > now) return false;
  return (
    canonicalizePermalink(reply.threadPermalink) === watch.threadPermalink ||
    (reply.replyToPermalink !== undefined &&
      canonicalizePermalink(reply.replyToPermalink) === watch.permalink)
  );
}

const inScope = inScopeFollowUpReply;

export type OutcomeLabelSet = {
  fixConfirmed: boolean;
  disagreement: boolean;
  stillBroken: boolean;
};

/** Regex labeller used as the source of truth until the agreement report says otherwise. */
export function regexOutcomeLabels(reply: FollowUpReply): OutcomeLabelSet {
  const text = signalText(reply.body);
  const stillBroken = BROKEN.test(text);
  const disagreement = DISAGREEMENT.test(text);
  const fixConfirmed =
    !stillBroken && !disagreement && reply.authorIsOp && FIX_CONFIRMED.test(text);
  return { fixConfirmed, disagreement, stillBroken };
}

/** A question nested under another user's reply is aimed at that user, not the founder. */
function directedAtFounder(watch: FollowUpWatch, reply: FollowUpReply): boolean {
  const parent = reply.replyToPermalink;
  return (
    parent === undefined ||
    canonicalizePermalink(parent) === watch.permalink ||
    canonicalizePermalink(parent) === watch.threadPermalink
  );
}

function classify(watch: FollowUpWatch, reply: FollowUpReply): FollowUpSignal | "thank_you" | null {
  const text = signalText(reply.body);
  if (BROKEN.test(text) || DISAGREEMENT.test(text)) return "technical_correction";
  if (reply.authorIsOp && FIX_CONFIRMED.test(text)) return "op_confirmed_fix";
  if (QUESTION.test(text) && directedAtFounder(watch, reply)) return "direct_question";
  if (THANKS.test(text)) return "thank_you";
  return null;
}

/**
 * Pure classification of one check. A stopped watch (handled or expired)
 * observes nothing, and a busy thread without one of the three signals nudges no
 * one: reply counts and upvotes only ever surface as the `upvote` outcome.
 */
export function evaluateFollowUpCheck(
  watch: FollowUpWatch,
  replies: readonly FollowUpReply[],
  options: { now: number },
): FollowUpCheck {
  const status = followUpWatchStatus(watch, options.now);
  if (status !== "active") return { status, nudges: [], outcomes: [] };

  const postedAt = Date.parse(watch.postedAt);
  const nudges: FollowUpNudge[] = [];
  const carried = new Map<"op_confirmed_fix" | "thank_you", Extract<FollowUpObservation, { replyId: string }>>();
  let upvotes = 0;

  for (const reply of replies) {
    if (!inScope(watch, reply, postedAt, options.now)) continue;
    upvotes += reply.upvotes;
    if (reply.authorIsFounder) continue;
    const label = classify(watch, reply);
    if (!label) continue;
    const citation = { replyId: reply.id, permalink: canonicalizePermalink(reply.permalink) };
    // `op_confirmed_fix` is both a nudge and an outcome; thanks is an outcome only.
    const outcome = label === "op_confirmed_fix" || label === "thank_you" ? label : undefined;
    if (label !== "thank_you") nudges.push({ signal: label, ...citation });
    if (outcome && !carried.has(outcome)) carried.set(outcome, { signal: outcome, ...citation });
  }

  const outcomes: FollowUpObservation[] = [];
  for (const signal of outcomeSignal.options) {
    if (signal === "upvote") {
      if (upvotes > 0) outcomes.push({ signal, permalink: watch.permalink, upvotes });
    } else {
      const observation = carried.get(signal);
      if (observation) outcomes.push(observation);
    }
  }
  return { status, nudges, outcomes };
}
