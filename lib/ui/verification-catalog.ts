import { defineCatalog } from "@json-render/core";
// The /schema subpath is React-free (same reason as lib/ui/catalog.ts): a
// Worker's react-server build cannot evaluate the root export.
import { schema } from "@json-render/react/schema";
import { z } from "zod";

/**
 * Server-only claim-receipt catalog (issue #88 review fix). Claim receipts are
 * verdicts the verifier produces; they are never vocabulary an agent may emit,
 * so they must NOT live in `workspaceCatalog` (which `render-ui` exposes to the
 * model). This catalog validates only server-built `buildClaimReceiptSpec`
 * output — a model spec containing a ClaimReceipt/ClaimReceipts component is
 * refused by `workspaceCatalog` because it is not declared there.
 */
export const claimReceiptCatalog = defineCatalog(schema, {
  components: {
    ClaimReceipts: {
      props: z.object({
        decision: z.enum(["show_receipts", "needs_narrowing", "abstain"]),
        blocked: z.boolean(),
      }),
      description:
        "The brief-level claim policy: show receipts, narrow the wording, or abstain. Blocked means the reply brief must not ship.",
    },
    ClaimReceipt: {
      props: z.object({
        claimId: z.string(),
        claimText: z.string(),
        verdict: z.enum(["supported", "needs_narrowing", "contradicted", "unverified"]),
        passageId: z.string().nullable(),
        quote: z.string().nullable(),
        // Defense-in-depth: only https source links are renderable, so a
        // javascript:/data: URL can never reach the console.
        canonicalUrl: z.string().regex(/^https:\/\//, "canonical source URLs must be https").nullable(),
        reasons: z.array(z.string()),
        narrowedText: z.string().nullable(),
      }),
      description:
        "One claim's verification verdict and its exact passage+quote receipt (or the reason it was not verified).",
    },
  },
  actions: {},
});
