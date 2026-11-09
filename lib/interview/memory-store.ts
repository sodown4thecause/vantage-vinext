import type { InterviewState, InterviewStore, InterviewTurnInput, InterviewTurnResult } from "./types";

const stores = new Map<string, Map<string, InterviewState>>();

function wsStore(workspaceId: string): Map<string, InterviewState> {
  let s = stores.get(workspaceId);
  if (!s) {
    s = new Map();
    stores.set(workspaceId, s);
  }
  return s;
}

function hasAllConfirmed(confirm: Record<string, string | undefined> | undefined): boolean {
  if (!confirm) return false;
  const required = ["productDescription", "targetCustomer", "competitors", "communities", "keywords"] as const;
  return required.every((k) => typeof confirm[k] === "string" && confirm[k]!.trim().length > 0);
}

export function resetMemoryInterviewStore(): void {
  stores.clear();
}

export const memoryInterviewStore: InterviewStore = {
  async turn(input: InterviewTurnInput): Promise<InterviewTurnResult> {
    const ws = wsStore(input.workspaceId);
    const now = new Date().toISOString();

    if (input.conversationId) {
      const existing = ws.get(input.conversationId);
      if (!existing) return { ok: false, status: 404, body: { error: "not_found" } };
      if (existing.complete) return { ok: false, status: 409, body: { error: "already_complete" } };

      if (input.confirm && hasAllConfirmed(input.confirm)) {
        existing.answers = { ...existing.answers, ...input.confirm };
        existing.complete = true;
        existing.updatedAt = now;
        return {
          ok: true,
          status: 200,
          body: { conversationId: existing.conversationId, complete: true, message: "Profile saved." },
        };
      }

      existing.answers = { ...existing.answers, ...(input.confirm ?? {}) };
      existing.updatedAt = now;
      return {
        ok: true,
        status: 200,
        body: { conversationId: existing.conversationId, complete: false, message: "Got it. What's next?" },
      };
    }

    const conversationId = crypto.randomUUID();
    const state: InterviewState = {
      conversationId,
      workspaceId: input.workspaceId,
      answers: input.answer ? { productUrl: input.answer } : {},
      complete: false,
      createdAt: now,
      updatedAt: now,
    };
    ws.set(conversationId, state);
    return {
      ok: true,
      status: 200,
      body: {
        conversationId,
        complete: false,
        message: "What's your product's website? I'll draft your profile from it.",
      },
    };
  },

  reset() {
    resetMemoryInterviewStore();
  },
};
