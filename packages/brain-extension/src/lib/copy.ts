/**
 * Formats a brief as copyable text. An illustrative sample is always labeled —
 * even when copied — so a founder can never mistake a demo for a real result.
 */
import type { Brief } from "./brief-contract";

export const ILLUSTRATIVE_LABEL = "Illustrative sample";

export function copyText(brief: Brief): string {
  const lines = [
    brief.illustrative ? ILLUSTRATIVE_LABEL : undefined,
    `Question: ${brief.suggestedQuestion}`,
    `Evidence: ${brief.supportingPassage.text}`,
    `Source: ${brief.supportingPassage.source}`,
    `Conditions: ${brief.supportingPassage.conditions}`,
    `Limit: ${brief.supportingPassage.limit}`,
    `Community: ${brief.community.name} — ${brief.community.reason}`,
    `Rule check: ${brief.community.ruleCheck}`,
  ].filter((line): line is string => line !== undefined);

  return lines.join("\n\n");
}
