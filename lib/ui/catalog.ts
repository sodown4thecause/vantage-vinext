import { defineCatalog } from "@json-render/core";
// The /schema subpath is React-free; the root export pulls in hooks that the
// Worker's react-server build cannot evaluate (createContext is absent), which
// 500s any route that imports the catalog.
import { schema } from "@json-render/react/schema";
import { z } from "zod";

const LANES = ["gtm", "seo", "geo", "content"] as const;

/**
 * The complete vocabulary an agent may emit, and nothing else: the renderer
 * refuses any other component, and the only actions are the two decisions an
 * ApprovalCard can carry. Extend this when a lane needs a widget, not before.
 */
export const workspaceCatalog = defineCatalog(schema, {
  components: {
    Card: {
      props: z.object({
        title: z.string(),
        tone: z.enum(["default", "warning", "success"]).nullable(),
      }),
      description: "A titled container that groups the answer below it.",
    },
    Metric: {
      props: z.object({
        label: z.string(),
        value: z.string(),
        delta: z.string().nullable(),
      }),
      description: "One headline number with an optional change, such as a score or count.",
    },
    DataTable: {
      props: z.object({
        columns: z.array(z.string()),
        rows: z.array(z.array(z.string())),
      }),
      description: "Rows of short text for keywords, SERPs, backlinks or referring domains.",
    },
    ArtifactCard: {
      props: z.object({
        lane: z.enum(LANES),
        title: z.string(),
        body: z.string(),
      }),
      description: "A saved draft, digest item or artifact from one of the four lanes.",
    },
    ApprovalCard: {
      props: z.object({
        actionId: z.string(),
        summary: z.string(),
        risk: z.string().nullable(),
      }),
      description:
        "Asks the human to approve or deny one gated action (sending, publishing, a paid provider call). Never describe the action as already done.",
    },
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
  actions: {
    approve: { description: "Approve the gated action so it may run." },
    deny: { description: "Deny the gated action; nothing runs." },
  },
});
