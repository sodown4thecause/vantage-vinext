/**
 * #146 [S02b.1] Clef Flash shadow experiment on ambiguous threads.
 *
 * Pure module: no model/provider calls, no DB, no env, no bindings. The model
 * adapter is injected by the caller and returns exactly ONE typed choice
 * (`surface` or one of the four SkipReason values). Rationale is constructed
 * here in code, never trusted from model output.
 *
 * Structural rules still run first in `evaluateAbstentionGate`; the model is
 * only wired for the ambiguous residual and is always shadow-only. HN is
 * research/links-only outside model control. Missing workspace context can
 * never become a confident skip.
 */

import {
  SKIP_REASONS,
  evaluateAbstentionGate,
  isSkipReason,
  type GateConfig,
  type GatePlatform,
  type GateResult,
  type GateThreadInput,
  type JudgeVerdict,
  type ResidualGateJudge,
  type ResidualJudgeInput,
  type SkipReason,
} from "@/lib/gate/abstention-gate";

export const CLEF_FLASH_CHOICES = ["surface", ...SKIP_REASONS] as const;
export type ClefFlashChoice = (typeof CLEF_FLASH_CHOICES)[number];

export function isClefFlashChoice(value: unknown): value is ClefFlashChoice {
  return value === "surface" || isSkipReason(value);
}

/** Bounds applied to every projection, before any model can see the thread. */
export const CLEF_FLASH_DISPLAY_LIMITS = {
  maxTitleChars: 240,
  maxBodyChars: 4000,
  maxDiscussionItems: 6,
  maxDiscussionItemChars: 500,
  maxDiscussionTotalChars: 1500,
  maxCapabilities: 12,
  maxCapabilityChars: 200,
} as const;

export type DiscussionComment = {
  workspaceId: string;
  text: string;
  /** False excludes the comment; omitted means permitted. */
  permitted?: boolean;
};

export type FounderCapability = {
  workspaceId: string;
  capability: string;
  /** False excludes the capability; omitted means permitted. */
  permitted?: boolean;
};

/** Workspace-scoped context handed to the projection builder. */
export type ClefFlashContext = {
  workspaceId: string;
  founderCapabilities?: readonly FounderCapability[];
  discussion?: readonly DiscussionComment[];
};

/** Structural fields only: author, metrics and other metadata are not accepted. */
export type ProjectionSource = {
  title?: string;
  body: string;
  opReplies?: readonly string[];
};

/** Exactly what a future Clef Flash adapter may receive. */
export type ClefFlashProjection = {
  title: string;
  body: string;
  discussion: string[];
  founderCapabilities: string[];
};

/** Injected seam: returns a single typed choice, nothing else. */
export type ClefFlashAdapter = {
  classify(
    projection: ClefFlashProjection,
  ): ClefFlashChoice | Promise<ClefFlashChoice>;
};

const DEFAULT_TIMEOUT_MS = 5000;

function truncate(value: string, maxChars: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function sameWorkspace(a: string, b: string): boolean {
  const left = a.trim();
  const right = b.trim();
  return left !== "" && left === right;
}

/**
 * Build the sanitized, bounded projection. Only fields explicitly named here
 * can reach the adapter; author identity, metrics and nonessential metadata
 * have no path into the object.
 */
export function buildClefFlashProjection(
  source: ProjectionSource,
  context?: ClefFlashContext | null,
): ClefFlashProjection {
  const limits = CLEF_FLASH_DISPLAY_LIMITS;
  const workspaceId = context?.workspaceId?.trim() ?? "";
  const discussion: string[] = [];
  let discussionChars = 0;

  const addDiscussion = (raw: string) => {
    if (discussion.length >= limits.maxDiscussionItems) return;
    const remaining = limits.maxDiscussionTotalChars - discussionChars;
    if (remaining <= 0) return;
    const text = truncate(raw, Math.min(limits.maxDiscussionItemChars, remaining));
    if (!text) return;
    discussion.push(text);
    discussionChars += text.length;
  };

  for (const reply of source.opReplies ?? []) addDiscussion(String(reply));
  if (workspaceId) {
    for (const comment of context?.discussion ?? []) {
      if (comment.permitted === false) continue;
      if (!sameWorkspace(comment.workspaceId, workspaceId)) continue;
      addDiscussion(String(comment.text ?? ""));
    }
  }

  const founderCapabilities: string[] = [];
  if (workspaceId) {
    for (const capability of context?.founderCapabilities ?? []) {
      if (founderCapabilities.length >= limits.maxCapabilities) break;
      if (capability.permitted === false) continue;
      if (!sameWorkspace(capability.workspaceId, workspaceId)) continue;
      const text = truncate(String(capability.capability ?? ""), limits.maxCapabilityChars);
      if (text) founderCapabilities.push(text);
    }
  }

  return {
    title: truncate(source.title ?? "", limits.maxTitleChars),
    body: truncate(source.body ?? "", limits.maxBodyChars),
    discussion,
    founderCapabilities,
  };
}

/** True when the projection actually carries usable same-workspace founder context. */
function hasFounderContext(
  context: ClefFlashContext | null | undefined,
  projection: ClefFlashProjection,
): boolean {
  return Boolean(context?.workspaceId?.trim()) && projection.founderCapabilities.length > 0;
}

const SKIP_RATIONALE: Record<SkipReason, string> = {
  "already-answered":
    "Clef Flash chose skip (already-answered): the projected discussion resolves the thread.",
  "no-concrete-opening":
    "Clef Flash chose skip (no-concrete-opening): the projected thread has no concrete opening to answer.",
  "nothing-new-from-this-founder":
    "Clef Flash chose skip (nothing-new-from-this-founder): the projected founder capabilities add nothing new.",
  "insufficient-evidence":
    "Clef Flash chose skip (insufficient-evidence): the projected evidence is insufficient.",
};

/** Map one typed choice to a gate verdict; rationale is always code-built. */
export function verdictFromClefFlashChoice(
  choice: unknown,
  projection: ClefFlashProjection,
  context?: ClefFlashContext | null,
): JudgeVerdict {
  if (!isClefFlashChoice(choice)) {
    throw new Error(`clef-flash returned an invalid choice: ${String(choice)}`);
  }
  if (choice === "surface") {
    return {
      decision: "surface",
      rationale:
        "Clef Flash chose surface: the projected thread may still have a live opening for this founder.",
    };
  }
  if (!hasFounderContext(context, projection)) {
    // A skip is a confident claim. Without workspace-scoped founder context we
    // cannot make it, so the gate fails open with an explicit explanation.
    return {
      decision: "surface",
      rationale: `Clef Flash proposed skip (${choice}) but workspace founder context is missing; surfacing fail-closed, not a confident skip.`,
    };
  }
  return {
    decision: "skip",
    reason: choice,
    rationale: SKIP_RATIONALE[choice],
  };
}

async function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`clef-flash timeout after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export type ClefFlashShadowJudgeOptions = {
  adapter: ClefFlashAdapter;
  context?: ClefFlashContext | null;
  timeoutMs?: number;
  onProjection?: (projection: ClefFlashProjection) => void;
};

/**
 * ResidualJudgeJudge seam for Clef Flash. Structural rules run before this is
 * ever reached; HN is still guarded here so it can never become a model call.
 */
export function createClefFlashShadowJudge(
  options: ClefFlashShadowJudgeOptions,
): ResidualGateJudge {
  const requested = options.timeoutMs;
  const timeoutMs =
    typeof requested === "number" && Number.isFinite(requested) && requested > 0
      ? requested
      : DEFAULT_TIMEOUT_MS;
  return async (input: ResidualJudgeInput): Promise<JudgeVerdict> => {
    if (input.platform === "hn") {
      return {
        decision: "skip",
        reason: "nothing-new-from-this-founder",
        rationale: "HN is research/links only; Clef Flash was not called.",
      };
    }
    const projection = buildClefFlashProjection(input, options.context ?? null);
    options.onProjection?.(projection);
    const choice = await withTimeout(
      Promise.resolve().then(() => options.adapter.classify(projection)),
      timeoutMs,
    );
    return verdictFromClefFlashChoice(choice, projection, options.context ?? null);
  };
}

export type ClefFlashShadowOptions = {
  adapter: ClefFlashAdapter;
  context?: ClefFlashContext | null;
  timeoutMs?: number;
  onProjection?: (projection: ClefFlashProjection) => void;
  /** Structural thresholds only; mode and judge are owned by this experiment. */
  gateConfig?: Omit<GateConfig, "judge" | "mode">;
};

/**
 * Shadow-only evaluation: always mode "shadow" so the visible result is never
 * hidden and the existing exploration path stays unmodified.
 */
export async function evaluateClefFlashShadow(
  thread: GateThreadInput,
  options: ClefFlashShadowOptions,
): Promise<GateResult> {
  return evaluateAbstentionGate(thread, {
    ...options.gateConfig,
    mode: "shadow",
    judge: createClefFlashShadowJudge(options),
  });
}

export type ShadowFixture = {
  id: string;
  platform: GatePlatform;
  /** Ground-truth label for the fixture; synthetic/permitted only. */
  expected: "surface" | "skip";
  thread: GateThreadInput;
  context?: ClefFlashContext | null;
};

export type ShadowArmMetrics = {
  surfaces: number;
  skips: number;
  falseSurfaces: number;
  falseSkips: number;
  errors: number;
};

export type ShadowPlatformReport = {
  platform: GatePlatform;
  fixtures: number;
  rulesOnly: ShadowArmMetrics;
  rulesPlusFlash: ShadowArmMetrics;
};

export type ShadowComparisonCase = {
  id: string;
  platform: GatePlatform;
  expected: "surface" | "skip";
  rulesOnly: GateResult;
  rulesPlusFlash: GateResult;
};

export type ShadowComparisonReport = {
  cases: ShadowComparisonCase[];
  platforms: ShadowPlatformReport[];
  errors: { id: string; platform: GatePlatform; arm: "rulesOnly" | "rulesPlusFlash"; errorReason: string }[];
};

function emptyMetrics(): ShadowArmMetrics {
  return { surfaces: 0, skips: 0, falseSurfaces: 0, falseSkips: 0, errors: 0 };
}

function score(
  rows: { result: GateResult; expected: "surface" | "skip" }[],
): ShadowArmMetrics {
  const metrics = emptyMetrics();
  for (const { result, expected } of rows) {
    if (result.gateStatus === "error") {
      metrics.errors += 1;
      continue;
    }
    // In shadow mode `decision` is always "surface"; the would-be decision is
    // explicitly `shadowDecision`. Score only that, never the visible result.
    const wouldBe = result.shadowDecision ?? result.decision;
    if (wouldBe === "skip") {
      metrics.skips += 1;
      if (expected === "surface") metrics.falseSkips += 1;
    } else {
      metrics.surfaces += 1;
      if (expected === "skip") metrics.falseSurfaces += 1;
    }
  }
  return metrics;
}

export type ClefFlashComparisonOptions = {
  adapter: ClefFlashAdapter;
  timeoutMs?: number;
  gateConfig?: Omit<GateConfig, "judge" | "mode">;
};

/**
 * Run rules-only and rules+Flash on identical fixtures. Both arms are shadow
 * and the report is per platform (false skips / false surfaces), never an
 * overall accuracy number. Errors stay separate from skips and surfaces.
 */
export async function compareRulesOnlyVsClefFlash(
  fixtures: readonly ShadowFixture[],
  options: ClefFlashComparisonOptions,
): Promise<ShadowComparisonReport> {
  const cases: ShadowComparisonCase[] = [];
  for (const fixture of fixtures) {
    const rulesOnly = await evaluateAbstentionGate(fixture.thread, {
      ...options.gateConfig,
      mode: "shadow",
    });
    const rulesPlusFlash = await evaluateClefFlashShadow(fixture.thread, {
      adapter: options.adapter,
      context: fixture.context ?? null,
      timeoutMs: options.timeoutMs,
      gateConfig: options.gateConfig,
    });
    cases.push({
      id: fixture.id,
      platform: fixture.platform,
      expected: fixture.expected,
      rulesOnly,
      rulesPlusFlash,
    });
  }

  const errors: ShadowComparisonReport["errors"] = [];
  for (const row of cases) {
    if (row.rulesOnly.gateStatus === "error") {
      errors.push({
        id: row.id,
        platform: row.platform,
        arm: "rulesOnly",
        errorReason: row.rulesOnly.errorReason ?? "unknown error",
      });
    }
    if (row.rulesPlusFlash.gateStatus === "error") {
      errors.push({
        id: row.id,
        platform: row.platform,
        arm: "rulesPlusFlash",
        errorReason: row.rulesPlusFlash.errorReason ?? "unknown error",
      });
    }
  }

  const platforms: ShadowPlatformReport[] = [];
  const seen = new Set<GatePlatform>();
  for (const row of cases) {
    if (seen.has(row.platform)) continue;
    seen.add(row.platform);
    const forPlatform = cases.filter((item) => item.platform === row.platform);
    platforms.push({
      platform: row.platform,
      fixtures: forPlatform.length,
      rulesOnly: score(
        forPlatform.map((item) => ({ result: item.rulesOnly, expected: item.expected })),
      ),
      rulesPlusFlash: score(
        forPlatform.map((item) => ({
          result: item.rulesPlusFlash,
          expected: item.expected,
        })),
      ),
    });
  }

  return { cases, platforms, errors };
}
