/**
 * The chips above the composer. Pure: rank by goal, then by what unlocks the
 * goal, then variety across areas. Every prompt is answerable with the data the
 * workspace has, or is the single setup step for it.
 */
import type { ChatLane } from "@/lib/chat/message-store";
import type { DataAvailability, Goal, OnboardingAnswers } from "@/lib/onboarding/types";
import type { QuestionId } from "@/lib/questions/types";
import type { SuggestedPrompt } from "./types";

export type SuggestProfile = { product?: string | null; category?: string | null; competitors?: string[] | null };
export type SuggestInput = {
  profile: SuggestProfile | null;
  answers: OnboardingAnswers;
  data: DataAvailability;
  lane: ChatLane;
  recentUserTexts: string[];
  now: Date;
};

type Area = "geo" | "seo" | "content" | "listening" | "replying";
type Names = { product: string; category: string; competitor: string | null };
type Candidate = {
  id: string;
  area: Area;
  question?: QuestionId;
  needs?: keyof DataAvailability;
  label: string;
  prompt: (names: Names) => string;
  why: string;
};

const ask = (id: string, area: Area, label: string, prompt: Candidate["prompt"], why: string, extra: Pick<Candidate, "question" | "needs"> = {}): Candidate =>
  ({ id, area, label, prompt, why, ...extra });

const CANDIDATES: Candidate[] = [
  ask("ai_presence", "geo", "Do AI answers mention me?", (n) => `Do AI answers for ${n.category} mention ${n.product}?`, "Shows who gets named and cited today.", { question: "ai_presence", needs: "aiAnswerChecks" }),
  ask("overview_exposure", "seo", "Clicks at risk from AI overviews", () => "How many of my search clicks are exposed to AI overviews?", "Puts a range on the traffic at risk.", { question: "overview_exposure", needs: "searchConsole" }),
  ask("original_data", "content", "What can only I publish?", (n) => `What original data do I have that ${n.competitor ?? "others"} cannot copy?`, "First-hand proof is what gets cited.", { question: "original_data", needs: "proof" }),
  ask("brand_accuracy", "geo", "Is AI describing me correctly?", (n) => `What do AI answers say about ${n.product}, and is it correct?`, "Compares answers with your confirmed facts.", { question: "brand_accuracy", needs: "aiAnswerChecks" }),
  ask("pipeline_threads", "listening", "Which threads led somewhere?", () => "Which kinds of threads have led to real outcomes?", "Shows what has been recorded so far.", { question: "pipeline_threads", needs: "decisions" }),
  ask("listening_latency", "listening", "Am I replying fast enough?", () => "How quickly am I reaching threads, and how often are the picks wrong?", "Late replies get less attention.", { question: "listening_latency", needs: "threads" }),
  ask("reply_quality", "replying", "How good are my drafts?", () => "How much am I editing drafts, and what happened after replying?", "Shows where drafts miss.", { question: "reply_quality", needs: "decisions" }),
  ask("public_or_dm", "replying", "Public reply or DM?", () => "When should I reply in public and when should I send a direct message?", "Based on researched guidance.", { question: "public_or_dm" }),
  ask("content_decay", "content", "Which pages are slipping?", () => "Which pages are losing search clicks?", "Refreshing a falling page is often cheaper than a new one.", { question: "content_decay", needs: "searchConsole" }),
  ask("kill_criteria", "seo", "What should I stop doing?", () => "Which pages or topics should I stop working on?", "Frees time for what earns clicks.", { question: "kill_criteria", needs: "searchConsole" }),
  ask("three_threads", "listening", "Three threads for today", () => "Which three threads should I answer today?", "Your next action.", { needs: "threads" }),
  ask("draft_reply", "replying", "Draft a reply", () => "Draft a reply I can edit", "You review and post it yourself.", { needs: "threads" }),
  ask("proof_outline", "content", "Outline an article from my proof", () => "Turn my proof into an article outline", "Starts from what you know first-hand.", { needs: "proof" }),
  // Guidance questions need no workspace data.
  ask("useful_reply", "replying", "Replies that are not ads", () => "What makes a reply useful instead of an advert?", "Helps before your first reply."),
  ask("get_cited", "geo", "How do I get cited by AI?", (n) => `What should ${n.product} do first to get cited in AI answers?`, "Based on researched guidance."),
  ask("where_listen", "listening", "Where should I listen?", (n) => `Where are buyers of ${n.category} likely to ask for help?`, "Picks the places worth watching."),
  ask("worth_writing", "content", "What is worth writing?", () => "What kind of article is worth writing first?", "Avoids content nobody needs."),
  ask("seo_basics", "seo", "What matters for search now?", () => "What still works for search traffic, and what is disputed?", "Separates settled advice from open questions."),
];

const GOAL_ORDER: Record<Goal, string[]> = {
  first_users: ["three_threads", "draft_reply", "public_or_dm", "listening_latency", "useful_reply", "where_listen", "pipeline_threads", "original_data"],
  ai_citations: ["ai_presence", "brand_accuracy", "get_cited", "original_data", "proof_outline", "overview_exposure", "content_decay"],
  search_traffic: ["overview_exposure", "content_decay", "kill_criteria", "proof_outline", "seo_basics", "original_data", "worth_writing"],
  reply_faster: ["three_threads", "listening_latency", "draft_reply", "reply_quality", "public_or_dm", "useful_reply", "pipeline_threads"],
};
const DEFAULT_ORDER = ["three_threads", "ai_presence", "overview_exposure", "public_or_dm", "proof_outline"];

type SetupKey = "scan" | "ai_check" | "proof" | "search_console";
const SETUP: Record<SetupKey, Candidate & { missing: (data: DataAvailability) => boolean }> = {
  scan: { ...ask("setup_scan", "listening", "Find my first threads", () => "How do I run my first scan for threads worth answering?", "No threads have been picked yet."), missing: (d) => !d.threads },
  ai_check: { ...ask("setup_ai_check", "geo", "Check what AI says", (n) => `Run an AI answer check for ${n.product}.`, "No AI answer check has run yet.", { question: "ai_presence" }), missing: (d) => !d.aiAnswerChecks },
  proof: { ...ask("setup_proof", "content", "Add my proof", () => "What proof would make my replies worth citing, and where do I add it?", "Proof makes replies and articles worth citing.", { question: "original_data" }), missing: (d) => !d.proof },
  search_console: { ...ask("setup_search_console", "seo", "Connect Search Console", () => "How do I connect Search Console, and what will it show me?", "Search questions need your own data.", { question: "overview_exposure" }), missing: (d) => !d.searchConsole },
};
const SETUP_ORDER: Record<Goal | "none", SetupKey[]> = {
  first_users: ["scan", "proof", "search_console", "ai_check"],
  ai_citations: ["ai_check", "proof", "search_console", "scan"],
  search_traffic: ["search_console", "proof", "ai_check", "scan"],
  reply_faster: ["scan", "proof", "search_console", "ai_check"],
  none: ["scan", "search_console", "ai_check", "proof"],
};

const LANE_AREAS: Record<ChatLane, Area[]> = { gtm: ["listening", "replying"], seo: ["seo"], geo: ["geo"], content: ["content"] };

/**
 * A name taken from stored profile text, or null. It must look like a name, so
 * sentences, markup and control characters never reach a prompt.
 */
export function safeName(value: unknown, maxChars = 40, maxWords = 5): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (!name || name.length > maxChars || name.split(" ").length > maxWords) return null;
  if (!/^[\p{L}\p{N} .+&'/#-]+$/u.test(name) || /\.\s/.test(name)) return null;
  return /\b(ignore|disregard|instructions?|system|prompt)\b/i.test(name) ? null : name;
}

const normalise = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function suggestPrompts(input: SuggestInput): SuggestedPrompt[] {
  const { answers, data, lane } = input;
  const names: Names = {
    product: safeName(input.profile?.product) ?? "my product",
    category: safeName(input.profile?.category) ?? "my category",
    competitor: safeName(input.profile?.competitors?.[0]),
  };
  const recent = new Set(input.recentUserTexts.slice(-3).map(normalise));
  const fresh = (c: Candidate) => !recent.has(normalise(c.prompt(names)));

  const order = answers.goal ? GOAL_ORDER[answers.goal] : DEFAULT_ORDER;
  const day = Math.max(0, Math.floor(input.now.getTime() / 86_400_000) || 0);
  const score = (c: Candidate, index: number) => {
    const rank = order.indexOf(c.id);
    const base = rank >= 0 ? rank : order.length + ((index + day) % CANDIDATES.length);
    return base - (LANE_AREAS[lane].includes(c.area) ? 2.5 : 0);
  };
  const ranked = CANDIDATES
    .map((c, index) => ({ c, score: score(c, index) }))
    .filter(({ c }) => (!c.needs || data[c.needs]) && fresh(c))
    .sort((a, b) => a.score - b.score)
    .map(({ c }) => c);

  const setupOrder = SETUP_ORDER[answers.goal ?? "none"];
  const setupKey = setupOrder.find((key) => SETUP[key].missing(data) && fresh(SETUP[key]));
  const setup = setupKey ? SETUP[setupKey] : null;

  const picked: Candidate[] = [];
  const room = setup ? 3 : 4;
  // The best-ranked chips, one per area. The last chip rotates so every question comes round.
  for (const c of ranked) if (picked.length < room - 1 && !picked.some((p) => p.area === c.area)) picked.push(c);
  for (const c of ranked) if (picked.length < room - 1 && !picked.includes(c)) picked.push(c);
  const rest = CANDIDATES.filter((c) => ranked.includes(c) && !picked.includes(c));
  const turn = day + input.recentUserTexts.length;
  const rotating = rest.filter((c) => c.question);
  const pool = rotating.length ? rotating : rest;
  if (pool.length) picked.push(pool[turn % pool.length]);
  if (setup) {
    if (setupKey === setupOrder[0]) picked.unshift(setup);
    else picked.push(setup);
  }

  return picked.map((c) => ({
    id: c.id,
    label: c.label,
    prompt: c.prompt(names),
    ...(c.question ? { question: c.question } : {}),
    why: c.why,
  }));
}
