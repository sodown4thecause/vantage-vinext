/**
 * Grounded community reply-draft policy for the GTM lane.
 *
 * Agents draft; Liam (a human) decides whether to post. Nothing here posts,
 * schedules, or delivers. Drafts must be expert-first and grounded in the
 * knowledge base — never promotional, never invented. A link appears only when
 * the asker explicitly requested one.
 */
export const REPLY_POLICY = {
  replyMode: "expert-first",
  autoPost: false,
  requiresHumanApproval: true,
  requiresCitations: true,
  promotionalLinks: "only-when-explicitly-requested",
} as const;

/** Guidance injected into drafting-agent prompts/tools. Keep factual and stable. */
export const REPLY_DRAFTING_GUIDANCE = [
  "Write an expert-first reply: answer the actual question with specific, useful detail.",
  "Ground every claim in the knowledge base and include citations; never invent facts.",
  "Never post automatically. Produce a draft for human review and approval.",
  "Never promote a product or drop a link. Include a link only when the asker explicitly requested one.",
].join(" ");

export type ReplyDraftCandidate = {
  url: string;
  reply: string;
  /** Knowledge-base citation ids/URLs. Required for a draft to be valid. */
  citations: string[];
  /** True only when the thread explicitly asked for a link. */
  linkRequested?: boolean;
};

export type ReplyDraftIssueCode = "empty-reply" | "missing-citations" | "unsolicited-link";

export type ReplyDraftIssue = {
  code: ReplyDraftIssueCode;
  message: string;
};

export type ReplyDraftValidation = {
  ok: boolean;
  issues: ReplyDraftIssue[];
};

const URL_RE = /\bhttps?:\/\/\S+/i;

export function validateReplyDraft(draft: ReplyDraftCandidate): ReplyDraftValidation {
  const issues: ReplyDraftIssue[] = [];
  if (!draft.reply || draft.reply.trim().length === 0) {
    issues.push({ code: "empty-reply", message: "Draft reply is empty." });
  }
  if (!draft.citations || draft.citations.length === 0) {
    issues.push({
      code: "missing-citations",
      message: "Draft has no knowledge-base citations; grounded drafts only.",
    });
  }
  if (!draft.linkRequested && URL_RE.test(draft.reply)) {
    issues.push({
      code: "unsolicited-link",
      message: "Draft contains a link but the asker did not explicitly request one.",
    });
  }
  return { ok: issues.length === 0, issues };
}
