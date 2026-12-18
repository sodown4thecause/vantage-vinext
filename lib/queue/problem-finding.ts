import type {
  ProblemGroup,
  ProblemGroupPlan,
  ProblemThread,
} from "@/lib/queue/problem-groups";

/**
 * Text-first problem finding formatter for workspace/chat surfaces.
 * Pure: formats counts from the supplied group and never invents evidence,
 * links or resolution state.
 */

export const DEFAULT_MAX_FINDING_LINKS = 6;
export const DEFAULT_MAX_FINDING_GROUPS = 5;
export const DEFAULT_MAX_FINDING_CHARS = 4_000;
const MAX_EVIDENCE_TITLE_CHARS = 120;
const TRUNCATION_MARKER = "\n[truncated]";

export type FormatProblemFindingOptions = {
  /** Optional synthesized summary supplied by the caller (Task 2); not generated here. */
  summary?: string;
  maxLinks?: number;
  maxChars?: number;
};

export type FormatProblemFindingsOptions = {
  /** Optional summaries keyed by group id. */
  summaries?: Record<string, string>;
  maxLinks?: number;
  maxGroups?: number;
  maxChars?: number;
};

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function truncateTitle(value: string, max: number): string {
  const title = oneLine(value);
  if (title.length <= max) return title;
  return `${title.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function boundLimit(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

function boundOutput(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const budget = Math.max(0, maxChars - TRUNCATION_MARKER.length);
  const truncated = `${text.slice(0, budget).trimEnd()}${TRUNCATION_MARKER}`;
  return truncated.slice(0, maxChars);
}

type EvidenceEntry = {
  thread: ProblemThread;
  role: "lead" | "alternative" | "research-only";
};

function collectEvidence(group: ProblemGroup): EvidenceEntry[] {
  const entries: EvidenceEntry[] = [];
  const seen = new Set<string>();
  const add = (thread: ProblemThread, role: EvidenceEntry["role"]) => {
    const key = `${thread.url}\u0000${thread.originalUrl}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({ thread, role });
  };

  if (group.lead) add(group.lead, "lead");
  for (const thread of group.alternatives) {
    add(thread, thread.platformRule.researchOnly ? "research-only" : "alternative");
  }
  for (const thread of group.researchLinks) add(thread, "research-only");
  return entries;
}

function allGroupThreads(group: ProblemGroup): ProblemThread[] {
  const threads = [
    ...(group.lead ? [group.lead] : []),
    ...group.alternatives,
    ...group.researchLinks,
  ];
  return [...new Set(threads)];
}

function evidenceLine(entry: EvidenceEntry): string {
  const { thread, role } = entry;
  const title = truncateTitle(thread.title, MAX_EVIDENCE_TITLE_CHARS) || "Untitled";
  return `- [${role} | ${thread.platform} | ${thread.resolution}] ${title} — ${thread.url}`;
}

/** Format one consolidated finding as concise, bounded plain text. */
export function formatProblemFinding(
  group: ProblemGroup,
  opts: FormatProblemFindingOptions = {},
): string {
  const maxLinks = boundLimit(opts.maxLinks, DEFAULT_MAX_FINDING_LINKS);
  const maxChars = boundLimit(opts.maxChars, DEFAULT_MAX_FINDING_CHARS);

  const summary = opts.summary ? oneLine(opts.summary) : "";
  const heading = summary || oneLine(group.title) || "Untitled problem";

  const threads = allGroupThreads(group);
  const platforms = new Set(threads.map((thread) => thread.platform)).size;
  const independent = group.independentSourceCount;
  const unresolved = group.openIssues;
  const researchCount = group.researchLinks.length;

  const leadSentence = group.lead
    ? "One has a strong opportunity for a useful contribution."
    : "No eligible lead right now.";
  const emptySuffix =
    !group.lead && group.outcome === "empty" && group.emptyReason
      ? ` ${oneLine(group.emptyReason)}`
      : "";

  const lines: string[] = [
    `Recurring problem: ${heading}`,
    `${independent} independent ${independent === 1 ? "conversation" : "conversations"} across ` +
      `${platforms} ${platforms === 1 ? "platform" : "platforms"}. ` +
      `${unresolved} ${unresolved === 1 ? "remains" : "remain"} unresolved. ` +
      `${leadSentence}${emptySuffix} Research links: ${researchCount}.`,
  ];

  const evidence = collectEvidence(group);
  if (evidence.length > 0) {
    lines.push("Evidence:");
    const shown = evidence.slice(0, maxLinks);
    for (const entry of shown) lines.push(evidenceLine(entry));
    const hidden = evidence.length - shown.length;
    if (hidden > 0) {
      lines.push(`  (+${hidden} more evidence ${hidden === 1 ? "link" : "links"})`);
    }
  }

  return boundOutput(lines.join("\n"), maxChars);
}

/** Format a plan's groups, honestly handling empty plans and bounded output. */
export function formatProblemFindings(
  plan: ProblemGroupPlan,
  opts: FormatProblemFindingsOptions = {},
): string {
  if (plan.groups.length === 0) return "No recurring problems found.";

  const maxGroups = boundLimit(opts.maxGroups, DEFAULT_MAX_FINDING_GROUPS);
  const maxLinks = boundLimit(opts.maxLinks, DEFAULT_MAX_FINDING_LINKS);
  const maxChars = boundLimit(opts.maxChars, DEFAULT_MAX_FINDING_CHARS);

  const shownGroups = plan.groups.slice(0, maxGroups);
  const omittedGroups = plan.groups.length - shownGroups.length;
  const sections = shownGroups.map((group) =>
    formatProblemFinding(group, {
      summary: opts.summaries?.[group.id],
      maxLinks,
    }),
  );
  if (omittedGroups > 0) {
    sections.push(
      `${omittedGroups} more problem ${omittedGroups === 1 ? "group" : "groups"} not shown.`,
    );
  }
  return boundOutput(sections.join("\n\n"), maxChars);
}
