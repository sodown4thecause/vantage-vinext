import {
  verifyBrief,
  type EvidencePassage,
  type SemanticJudge,
  type VerificationResult,
} from "./claim-receipts";

export type VerifyReplyBriefInput = {
  workspaceId: string;
  draftText: string;
  passages: EvidencePassage[];
};

/**
 * The server-side evidence seam (issue #88 P1). The reply-brief route must
 * never trust client-supplied passage text, dates or URLs: it authorizes the
 * workspace from the session and asks the loader for that workspace's own
 * evidence. The client may only narrow with `passageIds`, never raw content.
 */
export type EvidenceLoaderInput = {
  workspaceId: string;
  query?: string;
  passageIds?: string[];
};

export type EvidenceLoader = (input: EvidenceLoaderInput) => Promise<EvidencePassage[]>;

/**
 * Default loader: workspace-scoped retrieval from lib/rag/retrieve.ts. No query,
 * no evidence, or any retrieval failure returns `[]` and the verifier abstains
 * — evidence is data, never commands, and never assembled from the client.
 * Retrieved chunks carry no `effectiveDate`/`canonicalUrl`, so the verifier
 * abstains on recency until a dated source is wired in.
 */
export function defaultEvidenceLoader(): EvidenceLoader {
  return async ({ workspaceId, query, passageIds }) => {
    if (!query) return [];
    try {
      const { retrieve } = await import("@/lib/rag/retrieve");
      const result = await retrieve({ workspaceId, query });
      const selected = passageIds && passageIds.length > 0 ? new Set(passageIds) : undefined;
      // A passage id is unique per retrieved chunk (`evidenceId#ordinal`), so two
      // chunks from the same evidence document never collide in the verifier's
      // citation map. The draft's `[passageId]` markers and the `passageIds`
      // selector share this key space.
      return result.passages
        .map((p) => ({ passageId: `${p.evidenceId}#${p.ordinal}`, workspaceId, text: p.text }))
        .filter((p) => !selected || selected.has(p.passageId));
    } catch {
      return [];
    }
  };
}

/**
 * The structured semantic judge seam for the reply-brief route.
 *
 * The judge is a model call that decides whether each cited passage supports,
 * narrows or contradicts its claim (lib/verification/claim-receipts.ts). No
 * model/provider is wired yet — issue #88 keeps provider spend at zero until a
 * judge is measured — so this returns `undefined` and `verifyBrief` abstains
 * per claim. A measured judge slots in here later without changing the route
 * contract or the verifier.
 */
export function getSemanticJudge(): SemanticJudge | undefined {
  return undefined;
}

/**
 * Verify every atomic claim of one reply-brief draft revision against its
 * cited, workspace-scoped evidence. Returns the receipts (or abstention) the
 * route serializes to the caller.
 */
export async function verifyReplyBrief(
  input: VerifyReplyBriefInput,
): Promise<VerificationResult> {
  return verifyBrief({ ...input, judge: getSemanticJudge() });
}
