import { afterAll, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";

import { AGENT_DRAFT_SCOPE, AGENT_READ_SCOPE } from "@/lib/agent/config";
import { agentTools } from "@/lib/agent/mcp/tools";
import type { McpContext } from "@/lib/agent/mcp/protocol";
import { getDb } from "@/lib/db/client";
import {
  evidence,
  evidenceChunks,
  savedArtifacts,
  workspaces,
  workspaceContext,
} from "@/lib/db/schema";

const created: string[] = [];

async function workspace(name: string): Promise<string> {
  const [row] = await getDb()
    .insert(workspaces)
    .values({ name, slug: `${name}-${crypto.randomUUID().slice(0, 8)}` })
    .returning({ id: workspaces.id });
  created.push(row!.id);
  return row!.id;
}

function ctxFor(workspaceId: string): McpContext {
  return {
    workspaceId,
    userId: crypto.randomUUID(),
    scopes: [AGENT_READ_SCOPE, AGENT_DRAFT_SCOPE],
  };
}

function tool(name: string, deps = {}) {
  const found = agentTools(deps).find((candidate) => candidate.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

afterAll(async () => {
  if (created.length > 0) {
    await getDb().delete(workspaces).where(inArray(workspaces.id, created));
  }
});

describe("tool registry", () => {
  it("exposes four tools with the intended scopes", () => {
    const tools = agentTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "draft_reply",
      "get_workspace_context",
      "list_saved_artifacts",
      "search_evidence",
    ]);
    const scopes = Object.fromEntries(tools.map((t) => [t.name, t.requiredScope]));
    expect(scopes).toEqual({
      get_workspace_context: AGENT_READ_SCOPE,
      list_saved_artifacts: AGENT_READ_SCOPE,
      search_evidence: AGENT_READ_SCOPE,
      draft_reply: AGENT_DRAFT_SCOPE,
    });
  });
});

describe("get_workspace_context", () => {
  it("says plainly when the human has not filled it in", async () => {
    const ws = await workspace("ctx-empty");
    const value = (await tool("get_workspace_context").run({}, ctxFor(ws))) as {
      configured: boolean;
    };
    expect(value.configured).toBe(false);
  });

  it("returns the row when it exists", async () => {
    const ws = await workspace("ctx-full");
    await getDb().insert(workspaceContext).values({
      workspaceId: ws,
      product: "Vantage",
      audience: "founders",
      competitors: ["Acme"],
      topics: ["GTM"],
    });
    const value = (await tool("get_workspace_context").run({}, ctxFor(ws))) as {
      configured: boolean;
      product: string;
      competitors: string[];
    };
    expect(value).toMatchObject({
      configured: true,
      product: "Vantage",
      competitors: ["Acme"],
    });
  });
});

describe("list_saved_artifacts", () => {
  it("never returns another workspace's artifact", async () => {
    const mine = await workspace("art-mine");
    const theirs = await workspace("art-theirs");
    await getDb().insert(savedArtifacts).values([
      { workspaceId: mine, lane: "gtm", title: "mine", blocks: [] },
      { workspaceId: theirs, lane: "gtm", title: "theirs", blocks: [] },
    ]);

    const value = (await tool("list_saved_artifacts").run({}, ctxFor(mine))) as {
      artifacts: Array<{ title: string }>;
    };
    expect(value.artifacts.map((artifact) => artifact.title)).toEqual(["mine"]);
  });
});

describe("search_evidence", () => {
  it("refuses honestly on an empty workspace", async () => {
    const ws = await workspace("search-empty");
    const value = (await tool("search_evidence").run(
      { query: "pricing" },
      ctxFor(ws),
    )) as { refused: boolean; reason: string; passages: unknown[] };
    expect(value.refused).toBe(true);
    expect(value.reason).toBe("no_evidence");
    expect(value.passages).toEqual([]);
  });

  it("passes the credential's workspace to retrieval, never the input", async () => {
    const ws = await workspace("search-scope");
    const seen: string[] = [];
    const retriever = (async (input: { workspaceId: string }) => {
      seen.push(input.workspaceId);
      return {
        passages: [],
        refused: true,
        reason: "no_evidence",
        rerank: "skipped" as const,
        dense: "skipped" as const,
      };
    }) as unknown as typeof import("@/lib/rag/retrieve").retrieve;

    await tool("search_evidence", { retriever }).run(
      { query: "pricing", workspaceId: "00000000-0000-4000-8000-000000000999" },
      ctxFor(ws),
    );
    expect(seen).toEqual([ws]);
  });
});

describe("draft_reply", () => {
  it("says the model is unavailable instead of failing", async () => {
    const ws = await workspace("draft-noai");
    const value = (await tool("draft_reply", { ai: null }).run(
      { query: "pricing" },
      ctxFor(ws),
    )) as { drafted: boolean; reason: string };
    expect(value).toMatchObject({ drafted: false, reason: "model_unavailable" });
  });

  it("drafts from the workspace's own passages only", async () => {
    const mine = await workspace("draft-mine");
    const theirs = await workspace("draft-theirs");

    const [evidenceRow] = await getDb()
      .insert(evidence)
      .values({
        workspaceId: theirs,
        source: "test",
        externalId: crypto.randomUUID(),
        contentHash: crypto.randomUUID(),
        title: "Their private doc",
        body: "THEIR-SECRET-PRICING",
      })
      .returning({ id: evidence.id });
    await getDb().insert(evidenceChunks).values({
      workspaceId: theirs,
      evidenceId: evidenceRow!.id,
      ordinal: 0,
      text: "THEIR-SECRET-PRICING",
      tokens: 5,
    });

    const prompts: string[] = [];
    const ai = {
      async run(_model: string, input: unknown) {
        const messages = (input as { messages: Array<{ content: string }> }).messages;
        prompts.push(messages.map((message) => message.content).join("\n"));
        return { response: "A drafted reply." };
      },
    };

    const value = (await tool("draft_reply", { ai }).run(
      { evidenceId: evidenceRow!.id, query: "pricing" },
      ctxFor(mine),
    )) as { drafted: boolean; draft: string; citations: string[] };

    expect(value.drafted).toBe(true);
    expect(value.draft).toBe("A drafted reply.");
    // The other workspace's chunk is not readable by id and must not reach the model.
    expect(prompts.join("\n")).not.toContain("THEIR-SECRET-PRICING");
  });
});
