/** Decides whether a block is safe to draw and whether all of it will show. */
import { createParser } from "@openuidev/lang-core";
import { visualSpec } from "./spec";

export const MAX_PROGRAM_CHARS = 12_000;
export type Verdict = "ok" | "partial" | "failed";

/** Too long, or carrying OpenUI protocol markers or script blocks. */
export const isForbiddenProgram = (code: string) =>
  code.length > MAX_PROGRAM_CHARS || code.includes("]]>") || /openui-js/i.test(code);

const LAYOUT = new Set(["Stack", "Section", "StatRow"]);

function hasContent(node: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (Array.isArray(node)) return node.some((child) => hasContent(child, depth + 1));
  const element = node as { type?: unknown; typeName?: string; props?: Record<string, unknown> } | null;
  if (element?.type !== "element" || !element.typeName) return false;
  if (!LAYOUT.has(element.typeName)) return true;
  return hasContent(element.props?.children ?? element.props?.stats, depth + 1);
}

export function analyzeVisual(code: string): Verdict {
  if (isForbiddenProgram(code)) return "failed";
  try {
    const result = createParser(visualSpec.toJSONSchema(), "Stack").parse(code);
    // No tools exist here, so a program asking for one is refused whole.
    if (result.queryStatements.length || result.mutationStatements.length) return "failed";
    if (!hasContent(result.root)) return "failed";
    const broken = result.meta.errors.some((error) => error.severity !== "warning");
    return broken || result.meta.incomplete || result.meta.unresolved.length ? "partial" : "ok";
  } catch {
    return "failed";
  }
}
