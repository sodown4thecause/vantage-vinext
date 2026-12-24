import { evaluateClefFlashShadow } from "../lib/gate/clef-flash-shadow";
import { extractWithClairic } from "../lib/verification/clairic-extractor";
import { createClef2Judge } from "../lib/verification/clef2-judge";
import { verifyBrief, type EvidencePassage } from "../lib/verification/claim-receipts";

// Fixed adapter outputs exercise the production validation paths without inference.
// Keep the clock pinned so the evidence does not age out between replays.
const workspaceId = "synthetic";
const passage: EvidencePassage = {
  workspaceId, passageId: "p1", text: "Acme CLI supports Windows 11 and macOS 14.",
  canonicalUrl: "https://acme.invalid/platforms", effectiveDate: "2026-11-01",
  sourceKind: "first_party",
};

async function shadow(hasContext: boolean) {
  let called = false;
  const result = await evaluateClefFlashShadow({
    platform: "x", community: "sample", threadId: "example", ageHours: 2,
    body: "How do I install this CLI on Windows?",
  }, {
    context: hasContext ? {
      workspaceId,
      founderCapabilities: [{ workspaceId, capability: "CLI installation" }],
      discussion: [],
    } : null,
    adapter: {
      classify: async () => {
        called = true;
        return "already-answered" as const;
      },
    },
  });
  return called && result.gateStatus === "surface" && result.decision === "surface"
    && result.shadowDecision === (hasContext ? "skip" : "surface");
}

async function extraction(valid: boolean) {
  const text = "Duration: 30 seconds";
  const result = await extractWithClairic({
    text, passages: [{ ...passage, text }],
    adapter: { extract: async () => ({ items: [{
      value: 30, unit: "secs",
      sourceSpan: { passageId: "p1", start: 10, end: 20, text: valid ? "30 seconds" : "90 seconds" },
    }] }) },
  });
  if (!valid) return result.status === "abstained" && result.items.length === 0;
  const item = result.items[0];
  return result.status === "ok" && item?.value === 30 && item.unit === "s"
    && item.sourceSpan?.text === "30 seconds";
}

async function receipt(valid: boolean) {
  let called = false;
  const result = await verifyBrief({
    workspaceId, draftText: "Acme CLI supports Windows 11 [p1].",
    passages: [passage], now: new Date("2026-12-01T00:00:00Z"),
    judge: createClef2Judge({
      model: async ({ passages }) => {
        called = true;
        return { relation: "supports", passageId: "p1",
          spanId: valid ? passages[0].spans[0].spanId : "invented" };
      },
    }),
  });
  const claim = result.claims[0];
  if (!called || !claim) return false;
  return valid
    ? claim.verdict === "supported" && !result.policy.blocked && claim.receipt?.quote === passage.text
    : claim.verdict === "unverified" && result.policy.blocked && !claim.receipt;
}

const suites = ["clefFlash", "clairic", "clef2"] as const;
type Checks = Record<typeof suites[number], Array<() => Promise<boolean>>>;
const checks: Checks = {
  clefFlash: [() => shadow(true), () => shadow(false)],
  clairic: [() => extraction(true), () => extraction(false)],
  clef2: [() => receipt(true), () => receipt(false)],
};

export async function runReplay(pack: Checks = checks) {
  const counts = { clefFlash: 0, clairic: 0, clef2: 0 };
  const failures: string[] = [];
  let total = 0;
  for (const suite of suites) {
    if (!pack[suite].length) throw new Error("Empty replay suite");
    for (const check of pack[suite]) {
      total++;
      counts[suite]++;
      if (!(await check())) failures.push(`${suite}-${counts[suite]}`);
    }
  }
  return { ok: !failures.length, mode: "synthetic", version: 1, total,
    suites: counts, failed: failures.length, failures };
}
