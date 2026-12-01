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
