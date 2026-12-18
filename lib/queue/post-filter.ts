import type { CollectedConversation } from "@/lib/collectors/types";
import {
  canonicalProblemUrl,
  type ProblemThreadInput,
} from "@/lib/queue/problem-groups";

/**
 * Deterministic post filter (adapted from Leadgrep's post-filter) for the
 * problem-clustering pipeline. Pure TypeScript: no network, model calls,
 * clock reads, persistence or workspace leakage.
 */

export const MAX_POST_TITLE_CHARS = 500;
export const MAX_POST_TEXT_CHARS = 20_000;

export type TidyPostLike = {
  title?: string;
  text?: string;
  body?: string;
};

/** Trim and bound title (500) and text/body (20_000), preserving every other field. */
export function tidyPost<T extends TidyPostLike>(post: T): T {
  const out: TidyPostLike = { ...post };
  if (typeof post.title === "string") {
    out.title = post.title.trim().slice(0, MAX_POST_TITLE_CHARS);
  }
  if (typeof post.text === "string") {
    out.text = post.text.trim().slice(0, MAX_POST_TEXT_CHARS);
  }
  if (typeof post.body === "string") {
    out.body = post.body.trim().slice(0, MAX_POST_TEXT_CHARS);
  }
  return out as T;
}

export function tidyConversation<T extends CollectedConversation>(conversation: T): T {
  return tidyPost(conversation);
}

export type PostFilterReason =
  | "empty"
  | "duplicate"
  | "excluded_keyword"
  | "query_mismatch"
  | "invalid_url";

export type PostFilterRules = {
  /** When set, rows for another workspace are dropped without being returned. */
  workspaceId?: string;
  /** Case-insensitive substrings in title/text/body that reject a post. */
  excludedKeywords?: string[];
  /** At least one of these case-insensitive substrings must match. */
  keywords?: string[];
  /** Every one of these case-insensitive substrings must match. */
  matchKeywords?: string[];
  /** Small boolean query: AND, OR, NOT, parentheses, quoted phrases. */
  booleanQuery?: string;
};

export type FilterablePost = TidyPostLike & {
  url: string;
  id?: string;
  externalId?: string;
  workspaceId?: string;
};

export type RejectedPost<T> = {
  post: T;
  reason: PostFilterReason;
  detail?: string;
};

export type PostFilterResult<T> = {
  accepted: T[];
  rejected: Array<RejectedPost<T>>;
  /** Rows skipped because they belong to another workspace; never echoed. */
  foreignWorkspace: number;
};

export type ProblemInputFilterOptions = Omit<PostFilterRules, "workspaceId"> & {
  workspaceId: string;
};

export type RejectedProblemInput = {
  input: ProblemThreadInput;
  reason: PostFilterReason;
  detail?: string;
};

export type ProblemInputFilterResult = {
  accepted: ProblemThreadInput[];
  rejected: RejectedProblemInput[];
  foreignWorkspace: number;
};

type Token =
  | { kind: "and" | "or" | "not" | "(" | ")" }
  | { kind: "term" | "phrase"; value: string };

const OPERATOR_KINDS: Record<string, Token["kind"]> = {
  AND: "and",
  OR: "or",
  NOT: "not",
};

function tokenizeBooleanQuery(query: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < query.length) {
    const char = query[index]!;
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (char === "(" || char === ")") {
      tokens.push({ kind: char });
      index += 1;
      continue;
    }
    if (char === '"') {
      const end = query.indexOf('"', index + 1);
      if (end === -1) throw new Error("Unterminated quoted phrase in boolean query.");
      const value = query.slice(index + 1, end).trim();
      if (!value) throw new Error("Empty quoted phrase in boolean query.");
      tokens.push({ kind: "phrase", value });
      index = end + 1;
      continue;
    }
    let end = index;
    while (end < query.length && !/[\s()"]/.test(query[end]!)) end += 1;
    const word = query.slice(index, end);
    const operator = OPERATOR_KINDS[word.toUpperCase()];
    if (operator) tokens.push({ kind: operator as Token["kind"] } as Token);
    else tokens.push({ kind: "term", value: word });
    index = end;
  }
  return tokens;
}

type QueryNode =
  | { kind: "term"; value: string }
  | { kind: "not"; child: QueryNode }
  | { kind: "and"; left: QueryNode; right: QueryNode }
  | { kind: "or"; left: QueryNode; right: QueryNode };

/** Recursive-descent boolean query parser: NOT > AND > OR, parentheses, implicit AND. */
class BooleanQueryParser {
  private position = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): QueryNode {
    if (!this.tokens.length) throw new Error("Empty boolean query.");
    const node = this.parseOr();
    if (this.position !== this.tokens.length) {
      throw new Error("Unexpected token in boolean query.");
    }
    return node;
  }

  private peek(): Token | undefined {
    return this.tokens[this.position];
  }

  private parseOr(): QueryNode {
    let left = this.parseAnd();
    while (this.peek()?.kind === "or") {
      this.position += 1;
      const right = this.parseAnd();
      left = { kind: "or", left, right };
    }
    return left;
  }

  private parseAnd(): QueryNode {
    let left = this.parseNot();
    for (;;) {
      const next = this.peek();
      if (!next) break;
      if (next.kind === "and") {
        this.position += 1;
        const right = this.parseNot();
        left = { kind: "and", left, right };
        continue;
      }
      if (next.kind === "term" || next.kind === "phrase" || next.kind === "not" || next.kind === "(") {
        const right = this.parseNot();
        left = { kind: "and", left, right };
        continue;
      }
      break;
    }
    return left;
  }

  private parseNot(): QueryNode {
    if (this.peek()?.kind === "not") {
      this.position += 1;
      return { kind: "not", child: this.parseNot() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): QueryNode {
    const token = this.peek();
    if (!token) throw new Error("Unexpected end of boolean query.");
    if (token.kind === "(") {
      this.position += 1;
      const node = this.parseOr();
      if (this.peek()?.kind !== ")") {
        throw new Error("Missing closing parenthesis in boolean query.");
      }
      this.position += 1;
      return node;
    }
    if (token.kind === "term" || token.kind === "phrase") {
      this.position += 1;
      return { kind: "term", value: token.value.toLowerCase() };
    }
    throw new Error(`Unexpected token "${token.kind}" in boolean query.`);
  }
}

function evaluateQuery(node: QueryNode, haystack: string): boolean {
  switch (node.kind) {
    case "term":
      return haystack.includes(node.value);
    case "not":
      return !evaluateQuery(node.child, haystack);
    case "and":
      return evaluateQuery(node.left, haystack) && evaluateQuery(node.right, haystack);
    case "or":
      return evaluateQuery(node.left, haystack) || evaluateQuery(node.right, haystack);
  }
}

/** Case-insensitive phrase/substring boolean query. Malformed input matches nothing. */
export function matchesBooleanQuery(query: string, text: string): boolean {
  try {
    const ast = new BooleanQueryParser(tokenizeBooleanQuery(query)).parse();
    return evaluateQuery(ast, text.toLowerCase());
  } catch {
    return false;
  }
}

function postSearchText(post: TidyPostLike): string {
  return [post.title, post.text, post.body]
    .filter((part): part is string => typeof part === "string")
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n");
}

function normalizedKeywords(values: string[] | undefined): string[] {
  return (values ?? []).map((value) => value.trim()).filter(Boolean);
}

type Verdict = { reason: PostFilterReason; detail?: string };

function evaluatePost(
  post: TidyPostLike & { url: string; id?: string; externalId?: string; workspaceId?: string },
  rules: PostFilterRules,
  seenUrls: Set<string>,
  seenExternalIds: Set<string>,
): Verdict | null {
  const url = typeof post.url === "string" ? post.url.trim() : "";
  const canonical = canonicalProblemUrl(url);
  if (!canonical) return { reason: "invalid_url" };

  const haystack = postSearchText(post);
  if (!haystack) return { reason: "empty" };

  const scope = post.workspaceId ?? rules.workspaceId ?? "";
  const urlKey = `${scope}\u0000url:${canonical}`;
  if (seenUrls.has(urlKey)) return { reason: "duplicate", detail: "canonical_url" };

  const externalId =
    (typeof post.externalId === "string" ? post.externalId.trim() : "") ||
    (typeof post.id === "string" ? post.id.trim() : "");
  const externalKey = externalId
    ? `${scope}\u0000external:${externalId.toLowerCase()}`
    : undefined;
  if (externalKey && seenExternalIds.has(externalKey)) {
    return { reason: "duplicate", detail: "external_id" };
  }

  const lower = haystack.toLowerCase();
  const excluded = normalizedKeywords(rules.excludedKeywords);
  for (const keyword of excluded) {
    if (lower.includes(keyword.toLowerCase())) {
      return { reason: "excluded_keyword", detail: keyword };
    }
  }

  const anyKeywords = normalizedKeywords(rules.keywords);
  if (
    anyKeywords.length > 0 &&
    !anyKeywords.some((keyword) => lower.includes(keyword.toLowerCase()))
  ) {
    return { reason: "query_mismatch", detail: "keywords" };
  }

  const allKeywords = normalizedKeywords(rules.matchKeywords);
  for (const keyword of allKeywords) {
    if (!lower.includes(keyword.toLowerCase())) {
      return { reason: "query_mismatch", detail: `match_keyword:${keyword}` };
    }
  }

  const booleanQuery = rules.booleanQuery?.trim();
  if (booleanQuery && !matchesBooleanQuery(booleanQuery, haystack)) {
    return { reason: "query_mismatch", detail: "boolean_query" };
  }

  seenUrls.add(urlKey);
  if (externalKey) seenExternalIds.add(externalKey);
  return null;
}

/** Filter generic posts. First accepted occurrence wins for duplicate checks. */
export function filterPosts<T extends FilterablePost>(
  posts: T[],
  rules: PostFilterRules = {},
): PostFilterResult<T> {
  const accepted: T[] = [];
  const rejected: Array<RejectedPost<T>> = [];
  const seenUrls = new Set<string>();
  const seenExternalIds = new Set<string>();
  let foreignWorkspace = 0;

  for (const raw of posts) {
    if (
      rules.workspaceId !== undefined &&
      raw.workspaceId !== undefined &&
      raw.workspaceId !== rules.workspaceId
    ) {
      foreignWorkspace += 1;
      continue;
    }
    const post = tidyPost(raw);
    const verdict = evaluatePost(post, rules, seenUrls, seenExternalIds);
    if (verdict) rejected.push({ post, ...verdict });
    else accepted.push(post);
  }

  return { accepted, rejected, foreignWorkspace };
}

/** Filter normalized problem inputs for one workspace; foreign rows are never echoed. */
export function filterProblemInputs(
  inputs: ProblemThreadInput[],
  options: ProblemInputFilterOptions,
): ProblemInputFilterResult {
  const accepted: ProblemThreadInput[] = [];
  const rejected: RejectedProblemInput[] = [];
  const seenUrls = new Set<string>();
  const seenExternalIds = new Set<string>();
  let foreignWorkspace = 0;
  const { workspaceId, ...rules } = options;

  for (const raw of inputs) {
    if (raw.workspaceId !== workspaceId) {
      foreignWorkspace += 1;
      continue;
    }
    const input: ProblemThreadInput = {
      ...raw,
      conversation: tidyConversation(raw.conversation),
    };
    const verdict = evaluatePost(
      {
        url: input.conversation.url,
        title: input.conversation.title,
        text: input.conversation.text,
        workspaceId: input.workspaceId,
      },
      { ...rules, workspaceId },
      seenUrls,
      seenExternalIds,
    );
    if (verdict) rejected.push({ input, ...verdict });
    else accepted.push(input);
  }

  return { accepted, rejected, foreignWorkspace };
}
