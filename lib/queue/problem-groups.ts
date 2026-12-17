import type { CollectedConversation } from "@/lib/collectors/types";
import { canonicalizePermalink } from "@/lib/exemplars/types";
import {
  scoreConversation,
  type FiveSignalScore,
  type ProductProfile,
} from "@/lib/scoring/five-signals";

/**
 * Problem grouping (issue #150): a pure, workspace-scoped step over permitted
 * normalised conversations. It runs after collection/scoring and before the
 * human queue.
 *
 * Order matters:
 * 1. Drop foreign-workspace rows (no URLs or titles leave their tenant), then
 *    audit exclusions/deletions and invalid URLs.
 * 2. Canonicalise permalinks and collapse duplicate copies (same canonical
 *    thread, reposts, cross-posts) into source clusters. Every original thread
 *    is retained with its own link, timestamp, resolution and platform rule.
 * 3. Group related source clusters with deterministic topic + constraint
 *    similarity. Different versions, errors or environments never merge.
 * 4. Pick at most one eligible lead per group using the five-signal scorer's
 *    usefulness signals (momentum/popularity is deliberately excluded). HN is
 *    research/links only. If no thread qualifies, return research links or an
 *    honest empty group.
 *
 * No I/O, no model calls, no provider spend, no clock reads.
 */

export type ProblemPlatform = "reddit" | "x" | "hn" | "forum";

export type PlatformRule = {
  platform: ProblemPlatform;
  researchOnly: boolean;
  leadEligible: boolean;
  note: string;
};

export type PlatformRuleOverride = {
  researchOnly?: boolean;
  leadEligible?: boolean;
  note?: string;
};

export type ResolutionState = "open" | "solved" | "unknown";

export type DedupeReason = "canonical_url" | "repost" | "cross_post";

export type ProblemThreadInput = {
  /** Owning tenant. Rows for another workspace are dropped without leaking URLs. */
  workspaceId: string;
  conversation: CollectedConversation;
  /** Resolution state supplied by ingestion; defaults to "unknown". */
  resolution?: ResolutionState;
  /** Excluded by workspace policy or moderation; omitted from groups. */
  excluded?: boolean;
  excludedReason?: string;
  /** Deleted upstream; omitted from groups. */
  deleted?: boolean;
  /** Optional platform override; otherwise derived from the canonical URL. */
  platform?: ProblemPlatform;
  /** Optional community/platform rule override. HN can never be loosened. */
  platformRule?: PlatformRuleOverride;
  /** Precomputed scorer output; otherwise scoreConversation runs once with options.profile/now. */
  score?: FiveSignalScore;
};

export type ProblemGroupOptions = {
  workspaceId: string;
  profile: ProductProfile;
  now: number;
  /** Reply/staleness window; default 72h (same as the abstention gate). */
  maxAgeHours?: number;
  /** Minimum Jaccard topic similarity for grouping independent sources. */
  similarityThreshold?: number;
  /** Optional cap on returned groups after deterministic ranking. */
  maxGroups?: number;
};

export type ProblemConstraints = {
  /** e.g. "node@18", "next@14.2", "version@2.4.1" */
  versions: string[];
  /** e.g. "http@400", "code@ECONNREFUSED", "exception@typeerror", "cause@timeout" */
  errors: string[];
  /** e.g. "os@linux", "runtime@docker", "stage@production" */
  environments: string[];
};

export type ProblemThread = {
  /** Canonical permalink (canonicalizePermalink). */
  url: string;
  /** Permalink exactly as supplied by the collector, retained for provenance. */
  originalUrl: string;
  title: string;
  postedAt?: string;
  resolution: ResolutionState;
  platform: ProblemPlatform;
  platformRule: PlatformRule;
  /** True only when this individual thread can be the group lead. */
  eligible: boolean;
  ineligibleReasons: string[];
  stale: boolean;
  ageHours?: number;
  /** Five-signal usefulness without momentum/popularity. */
  usefulness: number;
  score: FiveSignalScore;
  provider: string;
  mocked: boolean;
  /** Duplicate-cluster identity (one independent source per cluster). */
  sourceCluster: string;
  /** Set on duplicate copies; points at the cluster representative's canonical URL. */
  duplicateOf?: string;
  dedupeReason?: DedupeReason;
};

export type ProblemOmissionReason = "deleted" | "excluded" | "invalid_url";

export type ProblemOmission = {
  url: string;
  reason: ProblemOmissionReason;
  detail?: string;
};

export type ProblemGroupOutcome = "lead" | "research" | "empty";

export type ProblemGroup = {
  id: string;
  title: string;
  /** Deterministic explanation of why these sources were grouped. */
  reason: string;
  outcome: ProblemGroupOutcome;
  /** Dedupe clusters represented (copies/reposts/cross-posts count once). */
  independentSourceCount: number;
  /** Independent source clusters with at least one unresolved thread. */
  openIssues: number;
  /** At most one eligible lead; null when none qualifies. */
  lead: ProblemThread | null;
  /** Every other original thread, expandable; duplicates are retained. */
  alternatives: ProblemThread[];
  /** Research-only platform threads (HN); never leads. */
  researchLinks: ProblemThread[];
  /** Repeated user claims are never promoted to verified product evidence. */
  claimEvidence: "unverified_user_reports";
  sharedTopics: string[];
  constraints: ProblemConstraints;
  bestUsefulness: number;
  duplicateCopiesCollapsed: number;
  emptyReason?: string;
};

export type ProblemGroupStats = {
  /** Input rows seen, including foreign-workspace rows. */
  read: number;
  /** Own-workspace, non-deleted, non-excluded, valid-URL conversations. */
  permitted: number;
  foreignWorkspace: number;
  deleted: number;
  excluded: number;
  invalidUrl: number;
  duplicateCopies: number;
  independentSources: number;
  groups: number;
  leadGroups: number;
  researchGroups: number;
  emptyGroups: number;
};

export type ProblemGroupPlan = {
  workspaceId: string;
  groups: ProblemGroup[];
  omitted: ProblemOmission[];
  stats: ProblemGroupStats;
};

export const DEFAULT_MAX_AGE_HOURS = 72;
export const TOPIC_SIMILARITY_THRESHOLD = 0.3;
export const MIN_SHARED_TOPICS = 2;

const USEFULNESS_WEIGHTS = {
  fit: 0.35,
  intent: 0.35,
  evidence: 0.2,
  timing: 0.1,
} as const;

/** Score a thread on usefulness only; momentum/popularity is excluded. */
export function usefulnessScore(score: FiveSignalScore): number {
  const value =
    score.signals.fit.score * USEFULNESS_WEIGHTS.fit +
    score.signals.intent.score * USEFULNESS_WEIGHTS.intent +
    score.signals.evidence.score * USEFULNESS_WEIGHTS.evidence +
    score.signals.timing.score * USEFULNESS_WEIGHTS.timing;
  return Math.round(value * 1000) / 1000;
}

export function canonicalProblemUrl(raw: string): string | undefined {
  try {
    return canonicalizePermalink(raw);
  } catch {
    return undefined;
  }
}

export function platformFromUrl(rawUrl: string): ProblemPlatform {
  let host: string;
  try {
    host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "forum";
  }
  if (host === "news.ycombinator.com") return "hn";
  if (host === "reddit.com" || host.endsWith(".reddit.com")) return "reddit";
  if (host === "x.com" || host === "twitter.com" || host.endsWith(".twitter.com")) return "x";
  return "forum";
}

const DEFAULT_PLATFORM_NOTES: Record<ProblemPlatform, string> = {
  hn: "HN is research/links only; never a lead.",
  reddit: "Reddit: lead eligible when open, fresh and community rules allow.",
  x: "X: lead eligible when open, fresh and platform rules allow.",
  forum: "Forum: lead eligible when open, fresh and platform rules allow.",
};

/** Platform rules; HN research-only can never be loosened by an override. */
export function platformRulesFor(
  platform: ProblemPlatform,
  override?: PlatformRuleOverride,
): PlatformRule {
  if (platform === "hn") {
    return {
      platform,
      researchOnly: true,
      leadEligible: false,
      note: override?.note ?? DEFAULT_PLATFORM_NOTES.hn,
    };
  }
  const researchOnly = override?.researchOnly ?? false;
  const leadEligible = !researchOnly && (override?.leadEligible ?? true);
  return {
    platform,
    researchOnly,
    leadEligible,
    note: override?.note ?? DEFAULT_PLATFORM_NOTES[platform],
  };
}

const NAMED_VERSIONS =
  /\b(node(?:\.js)?|python|react|next(?:\.js)?|postgres(?:ql)?|pg|typescript|go|java|ruby|php|rust|django|rails|vue|nuxt|svelte|bun|deno|npm|pnpm|yarn)\s*(?:v|version\s*)?(\d+(?:\.\d+)*)\b/gi;

const RUNTIME_NAMES: Record<string, string> = {
  "node.js": "node",
  nodejs: "node",
  node: "node",
  python: "python",
  react: "react",
  "next.js": "next",
  nextjs: "next",
  next: "next",
  postgresql: "postgres",
  postgres: "postgres",
  pg: "postgres",
  typescript: "typescript",
  go: "go",
  java: "java",
  ruby: "ruby",
  php: "php",
  rust: "rust",
  django: "django",
  rails: "rails",
  vue: "vue",
  nuxt: "nuxt",
  svelte: "svelte",
  bun: "bun",
  deno: "deno",
  npm: "npm",
  pnpm: "pnpm",
  yarn: "yarn",
};

const ERROR_CODE = /\b(?:E[A-Z][A-Z0-9_]{2,}|ERR_[A-Z0-9_]+)\b/g;
const EXCEPTION_NAME =
  /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|NullPointerException|ModuleNotFoundError|ImportError|KeyError|ValueError|RuntimeError|PermissionError|FileNotFoundError|InvalidOperationException|SegmentationFault)\b/gi;
const HTTP_STATUS = /\b([45]\d{2})\b/g;

const ROOT_CAUSES: Array<[RegExp, string]> = [
  [/permission denied|\beacces\b|\beperm\b/i, "permission-denied"],
  [/out of memory|\boom\b/i, "out-of-memory"],
  [/connection refused|\beconnrefused\b/i, "connection-refused"],
  [/connection reset|\beconnreset\b/i, "connection-reset"],
  [/\btimed? ?out\b|\btimeout\b/i, "timeout"],
  [/unauthori[sz]ed/i, "unauthorized"],
  [/forbidden/i, "forbidden"],
  [/rate limit|too many requests/i, "rate-limit"],
  [/certificate|\bssl\b|\btls\b/i, "tls"],
  [/\bcors\b/i, "cors"],
  [/hydration/i, "hydration"],
  [/circular dependency/i, "circular-dependency"],
  [/module not found|cannot find module|can't resolve|failed to resolve/i, "module-not-found"],
  [/address already in use|port .* in use/i, "port-in-use"],
  [/segmentation fault|segfault/i, "segfault"],
  [/no space left|disk full/i, "disk-full"],
  [/deadlock/i, "deadlock"],
  [/syntax error/i, "syntax-error"],
];

const ENVIRONMENT_RULES: Array<[RegExp, string]> = [
  [/\bwindows\b|\bwin32\b/i, "os@windows"],
  [/\bwsl2?\b/i, "os@wsl"],
  [/\bmacos\b|\bmac os\b|\bosx\b|\bdarwin\b/i, "os@macos"],
  [/\blinux\b|\bubuntu\b|\bdebian\b|\balpine\b|\bfedora\b|\bcentos\b/i, "os@linux"],
  [/\bandroid\b/i, "os@android"],
  [/\bios\b/i, "os@ios"],
  [/\barm64\b|\baarch64\b/i, "arch@arm64"],
  [/\bx86_64\b|\bx64\b|\bamd64\b/i, "arch@x64"],
  [/\bdocker\b|\bcontainer(?:ized|s)?\b/i, "runtime@docker"],
  [/\bkubernetes\b|\bk8s\b/i, "runtime@kubernetes"],
  [/\bcloudflare(?:\s+workers)?\b/i, "cloud@cloudflare"],
  [/\bvercel\b/i, "cloud@vercel"],
  [/\baws\s+lambda\b|\blambda\b/i, "cloud@lambda"],
  [/\bnetlify\b/i, "cloud@netlify"],
  [/\bproduction\b|\bprod\b/i, "stage@production"],
  [/\bstaging\b|\bstage\b/i, "stage@staging"],
  [/\bdevelopment\b|\blocal(?:host)?\b/i, "stage@local"],
  [/\bchrome\b|\bchromium\b/i, "browser@chrome"],
  [/\bfirefox\b/i, "browser@firefox"],
  [/\bsafari\b/i, "browser@safari"],
  [/\bmsedge\b|\bedge browser\b/i, "browser@edge"],
];

/** Extract deterministic constraint tokens (versions, errors, environments). */
export function extractConstraints(text: string): ProblemConstraints {
  const versions = new Set<string>();
  const errors = new Set<string>();
  const environments = new Set<string>();

  for (const match of text.matchAll(NAMED_VERSIONS)) {
    const rawName = match[1]!.toLowerCase();
    const name = RUNTIME_NAMES[rawName] ?? rawName;
    versions.add(`${name}@${match[2]!}`);
  }
  for (const match of text.matchAll(/\bv(\d+\.\d+(?:\.\d+)?)\b/gi)) {
    versions.add(`version@${match[1]!}`);
  }
  for (const match of text.matchAll(/\bversion\s+(\d+\.\d+(?:\.\d+)?)\b/gi)) {
    versions.add(`version@${match[1]!}`);
  }

  for (const match of text.matchAll(ERROR_CODE)) {
    errors.add(`code@${match[0]}`);
  }
  for (const match of text.matchAll(EXCEPTION_NAME)) {
    errors.add(`exception@${match[0].toLowerCase()}`);
  }
  for (const match of text.matchAll(HTTP_STATUS)) {
    errors.add(`http@${match[1]!}`);
  }
  for (const [pattern, name] of ROOT_CAUSES) {
    if (pattern.test(text)) errors.add(`cause@${name}`);
  }

  for (const [pattern, token] of ENVIRONMENT_RULES) {
    if (pattern.test(text)) environments.add(token);
  }

  return {
    versions: [...versions].sort(),
    errors: [...errors].sort(),
    environments: [...environments].sort(),
  };
}

function categoryValues(tokens: string[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const token of tokens) {
    const at = token.indexOf("@");
    if (at <= 0 || at === token.length - 1) continue;
    const category = token.slice(0, at);
    const value = token.slice(at + 1);
    const bucket = out.get(category);
    if (bucket) bucket.add(value);
    else out.set(category, new Set([value]));
  }
  return out;
}

function constraintListsCompatible(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return true;
  const left = categoryValues(a);
  const right = categoryValues(b);
  for (const [category, values] of left) {
    const other = right.get(category);
    if (!other || other.size === 0) continue;
    let shared = false;
    for (const value of values) {
      if (other.has(value)) {
        shared = true;
        break;
      }
    }
    if (!shared) return false;
  }
  return true;
}

/** Materially different versions, errors or environments are incompatible. */
export function constraintsCompatible(
  a: ProblemConstraints,
  b: ProblemConstraints,
): boolean {
  return (
    constraintListsCompatible(a.versions, b.versions) &&
    constraintListsCompatible(a.errors, b.errors) &&
    constraintListsCompatible(a.environments, b.environments)
  );
}

function mergeConstraints(
  a: ProblemConstraints,
  b: ProblemConstraints,
): ProblemConstraints {
  const merge = (left: string[], right: string[]) =>
    [...new Set([...left, ...right])].sort();
  return {
    versions: merge(a.versions, b.versions),
    errors: merge(a.errors, b.errors),
    environments: merge(a.environments, b.environments),
  };
}

const STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "this", "that", "these", "those", "have", "has",
  "had", "was", "were", "are", "been", "being", "will", "would", "could", "should",
  "can", "may", "might", "must", "not", "but", "you", "your", "yours", "our", "ours",
  "we", "they", "them", "their", "his", "her", "its", "it", "is", "be", "as", "at",
  "by", "on", "in", "of", "to", "or", "if", "then", "than", "so", "such", "into",
  "onto", "over", "under", "about", "after", "before", "during", "while", "when",
  "where", "which", "who", "whom", "what", "why", "how", "all", "any", "some", "more",
  "most", "much", "many", "very", "just", "also", "only", "even", "still", "again",
  "once", "here", "there", "now", "new", "old", "one", "two", "three", "four", "five",
  "six", "seven", "eight", "nine", "ten", "etc", "via", "per", "out", "off", "up",
  "down", "like", "get", "gets", "got", "getting", "use", "uses", "used", "using",
  "run", "runs", "ran", "running", "try", "tries", "tried", "trying", "make", "makes",
  "made", "making", "see", "sees", "seen", "seeing", "show", "shows", "showed",
  "showing", "know", "knows", "need", "needs", "needed", "want", "wants", "wanted",
  "work", "works", "worked", "working", "help", "helps", "helped", "please", "thanks",
  "thank", "hello", "hi", "hey", "question", "issue", "issues", "problem", "problems",
  "error", "errors", "fail", "fails", "failed", "failing", "failure", "failures",
  "bug", "bugs", "fix", "fixes", "fixed", "fixing", "broken", "break", "breaks",
  "breaking", "return", "returns", "returned", "returning", "throw", "throws", "threw",
  "throwing", "log", "logs", "logged", "detail", "details", "repro", "reproduce",
  "reproduction", "attempt", "attempts", "retry", "retries", "retried", "output",
  "outputs", "value", "values", "concrete", "same", "different", "another", "other",
  "others", "anyone", "someone", "people", "person", "recommend", "recommends",
  "recommended", "recommendation", "recommendations", "looking", "look", "find",
  "found", "finding", "hit", "hits", "hitting", "start", "starts", "started",
  "starting", "change", "changes", "changed", "changing", "variant", "thread", "post",
  "posted", "message", "messages", "text", "body", "link", "links", "number",
  "numbers", "summary", "extra", "full", "note", "notes", "read", "happens",
  "happened", "happening", "saw", "saying", "said", "say", "says", "consider",
  "considering", "anything", "something", "everything", "nothing", "actually",
  "really", "basically", "simply", "currently", "today", "yesterday", "week", "weeks",
  "day", "days", "hour", "hours", "minute", "minutes", "second", "seconds", "time",
  "times", "first", "third", "next", "last", "latest", "version", "versions", "http",
  "https", "www", "com", "org", "url", "uri", "feedback", "repro", "status", "check",
  "checks", "checking", "checked", "copying", "copy", "file", "files", "data",
  "reproduced", "reproduc", "twice", "request", "requests", "captured", "captur",
  "capture", "enough", "answer", "answers", "against", "remaining", "rest",
]);

const SYNONYMS: Record<string, string> = {
  rotating: "rotate",
  rotated: "rotate",
  rotation: "rotate",
  rotates: "rotate",
  failing: "fail",
  failed: "fail",
  fails: "fail",
  failure: "fail",
  failures: "fail",
  errors: "error",
  signatures: "signature",
  webhooks: "webhook",
  builds: "build",
  building: "build",
  returned: "return",
  returning: "return",
  returns: "return",
  copying: "copy",
  copied: "copy",
  permissions: "permission",
  connections: "connection",
  environments: "environment",
  deployments: "deployment",
  deploying: "deploy",
  deployed: "deploy",
};

function stem(token: string): string {
  const synonym = SYNONYMS[token];
  if (synonym) return synonym;
  if (token.length > 4 && token.endsWith("ies")) return `${token.slice(0, -3)}y`;
  if (token.length > 5 && token.endsWith("ing")) return token.slice(0, -3);
  if (token.length > 5 && token.endsWith("ed")) return token.slice(0, -2);
  if (token.length > 4 && /(?:ch|sh|x|z|s)es$/.test(token)) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

/** Topic tokens: lowercased, URL-stripped, stopword-filtered, lightly stemmed. */
export function extractTopicTokens(text: string): string[] {
  const cleaned = text.toLowerCase().replace(/https?:\/\/\S+/g, " ").replace(/\bwww\.\S+/g, " ");
  const out = new Set<string>();
  for (const raw of cleaned.split(/[^a-z0-9+#.]+/g)) {
    let token = raw.replace(/^[.+#-]+|[.+#-]+$/g, "");
    if (token.length < 3) continue;
    if (/^\d/.test(token)) continue;
    if (token.includes(".") && !/^[a-z][a-z0-9]*\.[a-z][a-z0-9]*$/.test(token)) {
      token = token.replace(/\./g, "");
    }
    token = stem(token);
    if (token.length < 3 || STOPWORDS.has(token)) continue;
    out.add(token);
  }
  return [...out].sort();
}

function sharedTokenCount(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const token of small) if (large.has(token)) shared += 1;
  return shared;
}

export function topicSimilarity(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
): number {
  if (!a.size || !b.size) return 0;
  const shared = sharedTokenCount(a, b);
  const union = a.size + b.size - shared;
  return union === 0 ? 0 : shared / union;
}

function normalizeTitle(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Dedupe identity for a canonical URL. Reddit post ids and HN/X item ids are
 * site-wide, so slug/comment/subdomain variants collapse to one thread.
 */
function threadIdentityKey(canonical: string): string {
  const url = new URL(canonical);
  const host = url.hostname.toLowerCase().replace(/^(?:www|old|new|i|m)\./, "");
  if (/(?:^|\.)reddit\.com$/.test(host)) {
    const match = /\/comments\/([a-z0-9]+)/i.exec(url.pathname);
    if (match) return `reddit:${match[1]!.toLowerCase()}`;
    return `reddit:${url.pathname.replace(/\/+$/, "").toLowerCase()}${url.search}`;
  }
  if (host === "news.ycombinator.com") {
    const id = url.searchParams.get("id");
    if (id) return `hn:${id}`;
  }
  if (host === "x.com" || host === "twitter.com" || host.endsWith(".twitter.com")) {
    const match = /\/status\/(\d+)/.exec(url.pathname);
    if (match) return `x:${match[1]}`;
  }
  return `${host}${url.pathname.replace(/\/+$/, "")}${url.search}`;
}

type WorkingThread = {
  thread: ProblemThread;
  canonical: string;
  urlKey: string;
  tokens: Set<string>;
  bodyTokens: Set<string>;
  titleNorm: string;
  constraints: ProblemConstraints;
};

type DuplicateCluster = {
  id: string;
  rep: WorkingThread;
  members: WorkingThread[];
  tokens: Set<string>;
  constraints: ProblemConstraints;
};

type WorkingGroup = {
  clusters: DuplicateCluster[];
  tokens: Set<string>;
  constraints: ProblemConstraints;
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

function duplicateMatch(
  a: WorkingThread,
  b: WorkingThread,
): { reason: DedupeReason; similarity: number } | null {
  if (a.urlKey === b.urlKey) {
    return { reason: "canonical_url", similarity: 2 };
  }
  if (!constraintsCompatible(a.constraints, b.constraints)) return null;
  const bodySim = topicSimilarity(a.bodyTokens, b.bodyTokens);
  const allSim = topicSimilarity(a.tokens, b.tokens);
  const sameTitle = a.titleNorm.length > 0 && a.titleNorm === b.titleNorm;
  const shared = sharedTokenCount(a.bodyTokens, b.bodyTokens);
  const identicalContent = allSim >= 0.92;
  const sameTitleCopy = sameTitle && bodySim >= 0.75 && shared >= 3;
  if (!identicalContent && !sameTitleCopy) return null;
  return {
    reason: a.thread.platform === b.thread.platform ? "repost" : "cross_post",
    similarity: Math.max(allSim, bodySim),
  };
}

function prepareThread(
  input: ProblemThreadInput,
  options: ProblemGroupOptions,
  maxAgeHours: number,
): WorkingThread {
  const canonical = canonicalProblemUrl(input.conversation.url)!;
  const platform = input.platform ?? platformFromUrl(canonical);
  const platformRule = platformRulesFor(platform, input.platformRule);
  const resolution: ResolutionState = input.resolution ?? "unknown";
  const score =
    input.score ??
    scoreConversation(input.conversation, options.profile, { now: options.now });
  const usefulness = usefulnessScore(score);

  const postedRaw = input.conversation.postedAt;
  const postedMs = postedRaw ? Date.parse(postedRaw) : Number.NaN;
  const timestampValid =
    Boolean(postedRaw) &&
    !Number.isNaN(postedMs) &&
    postedMs <= options.now + 3_600_000;
  const ageHours = timestampValid
    ? Math.max(0, (options.now - postedMs) / 3_600_000)
    : undefined;
  const stale = timestampValid ? ageHours! > maxAgeHours : false;

  const ineligibleReasons: string[] = [];
  if (platformRule.researchOnly) ineligibleReasons.push("research_only");
  else if (!platformRule.leadEligible) ineligibleReasons.push("platform_no_lead");
  if (resolution === "solved") ineligibleReasons.push("solved");
  if (!timestampValid) ineligibleReasons.push("unknown_timestamp");
  else if (stale) ineligibleReasons.push("stale");
  if (!score.draftable) ineligibleReasons.push("not_draftable");

  const thread: ProblemThread = {
    url: canonical,
    originalUrl: input.conversation.url,
    title: input.conversation.title,
    ...(postedRaw ? { postedAt: postedRaw } : {}),
    resolution,
    platform,
    platformRule,
    eligible: ineligibleReasons.length === 0,
    ineligibleReasons,
    stale,
    ...(ageHours !== undefined ? { ageHours: Math.round(ageHours * 1000) / 1000 } : {}),
    usefulness,
    score,
    provider: input.conversation.provenance.provider,
    mocked: input.conversation.provenance.mocked,
    sourceCluster: "",
  };

  const tokens = new Set(
    extractTopicTokens(`${input.conversation.title}\n${input.conversation.text}`),
  );
  const bodyTokens = new Set(extractTopicTokens(input.conversation.text));
  const constraints = extractConstraints(
    `${input.conversation.title}\n${input.conversation.text}`,
  );

  return {
    thread,
    canonical,
    urlKey: threadIdentityKey(canonical),
    tokens,
    bodyTokens,
    titleNorm: normalizeTitle(input.conversation.title),
    constraints,
  };
}

function buildClusters(threads: WorkingThread[]): DuplicateCluster[] {
  const clusters: DuplicateCluster[] = [];
  const sorted = [...threads].sort(
    (a, b) =>
      compareText(a.canonical, b.canonical) ||
      compareText(a.thread.originalUrl, b.thread.originalUrl) ||
      compareText(a.thread.title, b.thread.title),
  );

  for (const working of sorted) {
    let bestCluster: DuplicateCluster | null = null;
    let bestReason: DedupeReason | null = null;
    let bestSimilarity = -1;

    for (const cluster of clusters) {
      let match: { reason: DedupeReason; similarity: number } | null = null;
      for (const member of cluster.members) {
        const candidate = duplicateMatch(working, member);
        if (candidate && (!match || candidate.similarity > match.similarity)) {
          match = candidate;
        }
      }
      if (!match) continue;
      const better =
        !bestCluster ||
        (match.reason === "canonical_url" && bestReason !== "canonical_url") ||
        (match.reason === bestReason && match.similarity > bestSimilarity);
      if (better) {
        bestCluster = cluster;
        bestReason = match.reason;
        bestSimilarity = match.similarity;
      }
    }

    if (bestCluster) {
      bestCluster.members.push(working);
      working.thread.sourceCluster = bestCluster.id;
      working.thread.duplicateOf = bestCluster.rep.thread.url;
      working.thread.dedupeReason = bestReason!;
      bestCluster.constraints = mergeConstraints(
        bestCluster.constraints,
        working.constraints,
      );
      continue;
    }

    const id = `source:${working.canonical}`;
    working.thread.sourceCluster = id;
    clusters.push({
      id,
      rep: working,
      members: [working],
      tokens: working.tokens,
      constraints: working.constraints,
    });
  }

  return clusters;
}

function buildGroups(
  clusters: DuplicateCluster[],
  threshold: number,
): WorkingGroup[] {
  const groups: WorkingGroup[] = [];
  const sorted = [...clusters].sort((a, b) =>
    compareText(a.rep.canonical, b.rep.canonical),
  );

  for (const cluster of sorted) {
    let bestGroup: WorkingGroup | null = null;
    let bestSimilarity = -1;

    for (const group of groups) {
      if (!constraintsCompatible(group.constraints, cluster.constraints)) continue;
      const shared = sharedTokenCount(group.tokens, cluster.tokens);
      if (shared < MIN_SHARED_TOPICS) continue;
      const similarity = topicSimilarity(group.tokens, cluster.tokens);
      if (similarity < threshold) continue;
      if (!bestGroup || similarity > bestSimilarity) {
        bestGroup = group;
        bestSimilarity = similarity;
      }
    }

    if (bestGroup) {
      bestGroup.clusters.push(cluster);
      bestGroup.constraints = mergeConstraints(
        bestGroup.constraints,
        cluster.constraints,
      );
      continue;
    }

    groups.push({
      clusters: [cluster],
      tokens: cluster.tokens,
      constraints: cluster.constraints,
    });
  }

  return groups;
}

function buildThreadComparator() {
  return (a: ProblemThread, b: ProblemThread): number => {
    const aPosted = Date.parse(a.postedAt ?? "") || 0;
    const bPosted = Date.parse(b.postedAt ?? "") || 0;
    return (
      compareText(a.url, b.url) ||
      aPosted - bPosted ||
      compareText(a.originalUrl, b.originalUrl)
    );
  };
}

function finalizeGroup(group: WorkingGroup): ProblemGroup {
  const clusters = [...group.clusters].sort((a, b) =>
    compareText(a.rep.canonical, b.rep.canonical),
  );
  const allThreads = clusters.flatMap((cluster) => cluster.members.map((m) => m.thread));
  const byUrl = buildThreadComparator();
  const timestampDesc = (a: ProblemThread, b: ProblemThread) =>
    (Date.parse(b.postedAt ?? "") || 0) - (Date.parse(a.postedAt ?? "") || 0);

  const eligible = allThreads
    .filter((thread) => thread.eligible)
    .sort(
      (a, b) =>
        b.usefulness - a.usefulness ||
        timestampDesc(a, b) ||
        compareText(a.url, b.url),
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

  const sharedSet = new Set(clusters[0]?.rep.tokens ?? []);
  for (const cluster of clusters.slice(1)) {
    for (const token of [...sharedSet]) {
      if (!cluster.rep.tokens.has(token)) sharedSet.delete(token);
    }
  }
  const sharedTopics =
    clusters.length > 1
      ? [...sharedSet].sort()
      : [...(clusters[0]?.rep.tokens ?? [])].sort().slice(0, 5);

  const duplicateCopiesCollapsed = allThreads.length - clusters.length;
  const independentSourceCount = clusters.length;
  const openIssues = clusters.filter((cluster) =>
    cluster.members.some((member) => member.thread.resolution !== "solved"),
  ).length;
  const bestUsefulness = allThreads.reduce(
    (best, thread) => Math.max(best, thread.usefulness),
    0,
  );
  const outcome: ProblemGroupOutcome = lead
    ? "lead"
    : researchLinks.length > 0
      ? "research"
      : "empty";

  let reason: string;
  if (clusters.length > 1) {
    const topics = sharedTopics.slice(0, 8).join(", ") || "similar problem";
    reason =
      `Grouped ${clusters.length} independent sources on shared topics (${topics}); ` +
      "constraints compatible." +
      (duplicateCopiesCollapsed > 0
        ? ` ${duplicateCopiesCollapsed} duplicate ${duplicateCopiesCollapsed === 1 ? "copy" : "copies"} collapsed.`
        : "");
  } else if (allThreads.length > 1) {
    reason =
      `Collapsed ${duplicateCopiesCollapsed} duplicate/repost ` +
      `${duplicateCopiesCollapsed === 1 ? "copy" : "copies"} into 1 independent source; ` +
      "no other independent source matched.";
  } else {
    reason = "Unique problem; no related independent source matched.";
  }

  let emptyReason: string | undefined;
  if (outcome === "empty") {
    const reasons = [
      ...new Set(allThreads.flatMap((thread) => thread.ineligibleReasons)),
    ].sort();
    emptyReason = reasons.length
      ? `No eligible lead (${reasons.join(", ")}).`
      : "No eligible lead.";
  }

  const clusterIds = clusters.map((cluster) => cluster.id).sort();
  return {
    id: `problem:${fnv1aHex(clusterIds.join("\u0000"))}`,
    title: lead?.title ?? researchLinks[0]?.title ?? allThreads[0]?.title ?? "",
    reason,
    outcome,
    independentSourceCount,
    openIssues,
    lead,
    alternatives,
    researchLinks,
    claimEvidence: "unverified_user_reports",
    sharedTopics,
    constraints: group.constraints,
    bestUsefulness,
    duplicateCopiesCollapsed,
    ...(emptyReason ? { emptyReason } : {}),
  };
}

/**
 * Group related developer problems for one workspace. Pure and deterministic:
 * same inputs/options produce the same plan regardless of input order.
 */
export function groupProblemThreads(
  inputs: ProblemThreadInput[],
  options: ProblemGroupOptions,
): ProblemGroupPlan {
  const maxAgeHours = options.maxAgeHours ?? DEFAULT_MAX_AGE_HOURS;
  const threshold = options.similarityThreshold ?? TOPIC_SIMILARITY_THRESHOLD;
  const omitted: ProblemOmission[] = [];
  let foreignWorkspace = 0;
  let deleted = 0;
  let excluded = 0;
  let invalidUrl = 0;
  const working: WorkingThread[] = [];

  for (const input of inputs) {
    if (input.workspaceId !== options.workspaceId) {
      foreignWorkspace += 1;
      continue;
    }
    if (input.deleted) {
      deleted += 1;
      omitted.push({ url: input.conversation.url, reason: "deleted" });
      continue;
    }
    if (input.excluded) {
      excluded += 1;
      omitted.push({
        url: input.conversation.url,
        reason: "excluded",
        ...(input.excludedReason ? { detail: input.excludedReason } : {}),
      });
      continue;
    }
    if (!canonicalProblemUrl(input.conversation.url)) {
      invalidUrl += 1;
      omitted.push({ url: input.conversation.url, reason: "invalid_url" });
      continue;
    }
    working.push(prepareThread(input, options, maxAgeHours));
  }

  const clusters = buildClusters(working);
  const workingGroups = buildGroups(clusters, threshold);
  const allGroups = workingGroups.map(finalizeGroup);

  const outcomeRank = (outcome: ProblemGroupOutcome) =>
    outcome === "lead" ? 0 : outcome === "research" ? 1 : 2;
  allGroups.sort((a, b) => {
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

  const groups =
    options.maxGroups === undefined
      ? allGroups
      : allGroups.slice(0, Math.max(0, options.maxGroups));

  return {
    workspaceId: options.workspaceId,
    groups,
    omitted,
    stats: {
      read: inputs.length,
      permitted: working.length,
      foreignWorkspace,
      deleted,
      excluded,
      invalidUrl,
      duplicateCopies: Math.max(0, working.length - clusters.length),
      independentSources: clusters.length,
      groups: groups.length,
      leadGroups: groups.filter((group) => group.outcome === "lead").length,
      researchGroups: groups.filter((group) => group.outcome === "research").length,
      emptyGroups: groups.filter((group) => group.outcome === "empty").length,
    },
  };
}
