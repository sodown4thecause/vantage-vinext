import type { ClaimVerdict, VerificationResult } from "./claim-receipts";

/**
 * Constrained claim-receipt UI spec (issue #88). Maps one `VerificationResult`
 * onto the workspace json-render catalog: a `ClaimReceipts` policy container
 * with one `ClaimReceipt` child per claim. The spec carries only catalog
 * vocabulary, so the renderer refuses anything it does not declare.
 */

export type ClaimReceiptSpecElement = {
  type: "ClaimReceipts" | "ClaimReceipt";
  props: Record<string, unknown>;
  children: string[];
};

export type ClaimReceiptSpec = {
  root: string;
  elements: Record<string, ClaimReceiptSpecElement>;
};

function claimElement(claim: ClaimVerdict): ClaimReceiptSpecElement {
  return {
    type: "ClaimReceipt",
    props: {
      claimId: claim.claimId,
      claimText: claim.claimText,
      verdict: claim.verdict,
      passageId: claim.receipt?.passageId ?? null,
      quote: claim.receipt?.quote ?? null,
      canonicalUrl: claim.receipt?.canonicalUrl ?? null,
      reasons: claim.reasons,
      narrowedText: claim.narrowedText ?? null,
    },
    children: [],
  };
}

/**
 * Build the spec the console renders. The policy block (show_receipts /
 * needs_narrowing / abstain + blocked) is the container, so a blocked brief
 * is visibly blocked even when the claims below are still shown as evidence.
 */
export function buildClaimReceiptSpec(result: VerificationResult): ClaimReceiptSpec {
  const elements: Record<string, ClaimReceiptSpecElement> = {};
  const children: string[] = [];

  result.claims.forEach((claim, index) => {
    const key = `claim-${index}`;
    elements[key] = claimElement(claim);
    children.push(key);
  });

  elements.receipts = {
    type: "ClaimReceipts",
    props: {
      decision: result.policy.decision,
      blocked: result.policy.blocked,
    },
    children,
  };

  return { root: "receipts", elements };
}
