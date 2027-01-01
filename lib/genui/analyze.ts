/** Turns a block into a spec that is safe to draw, and says whether all of it will show. */
import { parseSpecStreamLine } from "@json-render/core";
import { COMPONENT_SPECS, type ComponentName } from "./spec";

export const MAX_SPEC_CHARS = 20_000;
export type Verdict = "ok" | "partial" | "failed";
export type VisualSpec = { root: string; elements: Record<string, { type: ComponentName; props: Record<string, unknown>; children: string[] }> };

const MAX_DEPTH = 12;
const isName = (type: unknown): type is ComponentName => typeof type === "string" && Object.hasOwn(COMPONENT_SPECS, type);

/**
 * Builds the spec again from only what we allow: known components, props that
 * match their schema, and children that exist. State, actions, visibility and
 * repeats are never copied, so a block can only draw.
 */
export function analyzeVisual(code: string): { verdict: Verdict; spec: VisualSpec | null } {
  const failed = { verdict: "failed" as const, spec: null };
  if (code.length > MAX_SPEC_CHARS) return failed;

  let root: unknown;
  let broken = false;
  const written = new Map<string, unknown>();
  for (const line of code.split("\n")) {
    if (!line.trim()) continue;
    const patch = parseSpecStreamLine(line);
    const key = /^\/elements\/([\w-]+)$/.exec(patch?.path ?? "")?.[1];
    if (patch?.op !== "add" && patch?.op !== "replace") broken = true;
    else if (patch.path === "/root") root = patch.value;
    else if (key) written.set(key, patch.value);
    else broken = true;
  }

  const elements: [string, VisualSpec["elements"][string]][] = [];
  const seen = new Set<string>();
  let content = false;
  /** Adds an element and its children; false when it cannot be drawn. */
  const add = (key: unknown, depth: number, only?: ComponentName): boolean => {
    if (typeof key !== "string" || seen.has(key) || depth > MAX_DEPTH) return false;
    const element = written.get(key) as { type?: unknown; props?: unknown; children?: unknown } | null | undefined;
    const type = element?.type;
    if (!isName(type) || (only && type !== only)) return false;
    const props = COMPONENT_SPECS[type].props.safeParse(element?.props ?? {});
    if (!props.success) return false;
    // Only a drawn element is used up; one refused here may still fit elsewhere.
    seen.add(key);
    const node = { type, props: props.data as Record<string, unknown>, children: [] as string[] };
    elements.push([key, node]);
    const children: unknown[] = Array.isArray(element?.children) ? element.children : [];
    if (element?.children != null && !Array.isArray(element.children)) broken = true;
    if (!("slots" in COMPONENT_SPECS[type])) {
      content = true;
      if (children.length) broken = true;
      return true;
    }
    const row = type === "StatRow";
    const limit = row ? 6 : 20;
    if (children.length > limit) broken = true;
    for (const child of children.slice(0, limit)) {
      if (add(child, depth + 1, row ? "Stat" : undefined)) node.children.push(child as string);
      else broken = true;
    }
    return true;
  };
  if (!add(root, 0) || !content) return failed;
  return { verdict: broken ? "partial" : "ok", spec: { root: root as string, elements: Object.fromEntries(elements) } };
}
