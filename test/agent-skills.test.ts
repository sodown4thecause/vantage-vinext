import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { agentTools } from "@/lib/agent/mcp/tools";
import { AGENT_ROSTER } from "@/lib/agents/roster";
import { SAVED_ARTIFACT_LANES } from "@/lib/workspace/lanes";

/**
 * #9: the installable skill is published to outside agents, so it must not
 * drift from the surfaces that actually ship. These checks fail when a tool,
 * lane, reference or agent name in the skill no longer exists — or when a new
 * one is missing from it.
 */

const ROOT = join(process.cwd(), "skills/vantage");
const SKILL = join(ROOT, "SKILL.md");

function read(path: string): string {
  return readFileSync(path, "utf8");
}

function frontmatter(markdown: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(markdown);
  if (!match) throw new Error("SKILL.md has no YAML frontmatter");
  const fields: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at > 0) fields[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return fields;
}

const skill = read(SKILL);
const meta = frontmatter(skill);

const linkedReferences = [...skill.matchAll(/\]\((references\/[a-z-]+\.md)\)/g)].map(
  (m) => m[1],
);
const referenceText = linkedReferences.map((ref) => read(join(ROOT, ref))).join("\n");
const tree = `${skill}\n${referenceText}`;

describe("vantage skill", () => {
  it("declares an installable name and a description that states the no-send rule", () => {
    expect(meta.name).toBe("vantage");
    expect(meta.description.length).toBeGreaterThan(80);
    expect(meta.description).toMatch(/never posts|never sends/i);
  });

  it("documents every MCP tool the server actually registers", () => {
    const tools = agentTools();
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(skill, `SKILL.md must mention ${tool.name}`).toContain(tool.name);
    }
  });

  it("covers every workspace lane and links a reference for it", () => {
    for (const lane of SAVED_ARTIFACT_LANES) {
      expect(skill, `SKILL.md must cover the ${lane} lane`).toContain(lane);
    }
    for (const ref of ["gtm", "seo", "geo", "content"]) {
      expect(linkedReferences).toContain(`references/${ref}.md`);
    }
  });

  it("links every reference from SKILL.md and keeps each one substantive", () => {
    expect(linkedReferences.length).toBeGreaterThanOrEqual(6);
    for (const ref of linkedReferences) {
      const body = read(join(ROOT, ref));
      expect(body.length, `${ref} is too short to teach anything`).toBeGreaterThan(300);
    }
  });

  it("names only agents that exist in the roster", () => {
    const known = new Set<string>(AGENT_ROSTER.map((entry) => entry.className));
    const named = new Set(
      [...tree.matchAll(/`([A-Z][A-Za-z0-9]*Agent)`/g)].map((m) => m[1]),
    );
    expect(named.size).toBeGreaterThan(0);
    for (const name of named) {
      expect(known, `${name} is not in lib/agents/roster.ts`).toContain(name);
    }
  });

  it("states the approval rule in both the skill and its approval reference", () => {
    const approvals = read(join(ROOT, "references/approvals.md"));
    for (const body of [skill, approvals]) {
      expect(body).toMatch(/agents draft[.,]? humans ship/i);
    }
  });
});
