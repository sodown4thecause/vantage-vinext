/**
 * Versioned, offline-validated manifest for the #144 developer benchmark.
 *
 * No collection or licensing grant lives here. The registry describes which
 * already-approved intake sources may appear in the benchmark, the rights
 * limits for permitted excerpts, and retention bounds. Private material must
 * stay outside git; a manifest row is only ever `public-permitted`.
 */
import path from "node:path";
import { z } from "zod";
import { UNSEEN_TARGET, findGroupLeakage, freezeNewest } from "./benchmark-split";

export const MANIFEST_TYPE = "contextfordev.developer-benchmark-manifest";
export const MANIFEST_VERSION = "1.0.0";
export const SOURCE_REGISTRY_VERSION = "1.0.0";

export const SOURCE_IDS = [
  "x",
  "reddit",
  "hacker-news",
  "devto",
  "stackoverflow",
  "github-discussions",
  "other",
] as const;
export type SourceId = (typeof SOURCE_IDS)[number];

export const EXCERPT_KINDS = ["title", "body", "comment", "metadata"] as const;
export type ExcerptKind = (typeof EXCERPT_KINDS)[number];

export const SLICE_IDS = [
  "non-hn-skip",
  "trap",
  "near-tie",
  "obsolete-claim",
  "disguised-promo",
] as const;
export type SliceId = (typeof SLICE_IDS)[number];

export const RESOLVED_STATUSES = ["resolved", "unresolved", "unknown"] as const;
export type ResolvedStatus = (typeof RESOLVED_STATUSES)[number];

export interface SourcePolicy {
  id: SourceId;
  label: string;
  approved: boolean;
  intake: string;
  rightsBasis: string;
  maxRetentionDays: number;
  maxExcerptChars: number;
  permittedExcerptKinds: readonly ExcerptKind[];
  researchOnly: boolean;
  liveCollectionPermitted: false;
}

export const SOURCE_REGISTRY: Record<SourceId, SourcePolicy> = {
  x: {
    id: "x",
    label: "X",
    approved: true,
    intake: "approved public-post intake only",
    rightsBasis: "public post analysis with bounded text excerpts; no media reuse",
    maxRetentionDays: 365,
    maxExcerptChars: 800,
    permittedExcerptKinds: ["title", "body", "comment", "metadata"],
    researchOnly: false,
    liveCollectionPermitted: false,
  },
  reddit: {
    id: "reddit",
    label: "Developer Reddit",
    approved: true,
    intake: "approved public-thread intake only",
    rightsBasis: "public thread analysis with bounded text excerpts and attribution",
    maxRetentionDays: 365,
    maxExcerptChars: 800,
    permittedExcerptKinds: ["title", "body", "comment", "metadata"],
    researchOnly: false,
    liveCollectionPermitted: false,
  },
  "hacker-news": {
    id: "hacker-news",
    label: "Hacker News",
    approved: true,
    intake: "research-only public-thread intake",
    rightsBasis: "research and linking only; outermost thread metadata/title excerpts",
    maxRetentionDays: 365,
    maxExcerptChars: 300,
    permittedExcerptKinds: ["title", "metadata"],
    researchOnly: true,
    liveCollectionPermitted: false,
  },
  devto: {
    id: "devto",
    label: "DEV.to",
    approved: true,
    intake: "approved article/comment-tree intake only",
    rightsBasis: "public article and comment excerpts with attribution",
    maxRetentionDays: 365,
    maxExcerptChars: 800,
    permittedExcerptKinds: ["title", "body", "comment", "metadata"],
    researchOnly: false,
    liveCollectionPermitted: false,
  },
  stackoverflow: {
    id: "stackoverflow",
    label: "Stack Overflow",
    approved: true,
    intake: "approved question/answer intake only",
    rightsBasis: "public Q&A excerpts under attribution",
    maxRetentionDays: 365,
    maxExcerptChars: 800,
    permittedExcerptKinds: ["title", "body", "comment", "metadata"],
    researchOnly: false,
    liveCollectionPermitted: false,
  },
  "github-discussions": {
    id: "github-discussions",
    label: "GitHub Discussions",
    approved: true,
    intake: "approved public discussion intake only",
    rightsBasis: "public discussion excerpts with attribution",
    maxRetentionDays: 365,
    maxExcerptChars: 800,
    permittedExcerptKinds: ["title", "body", "comment", "metadata"],
    researchOnly: false,
    liveCollectionPermitted: false,
  },
  other: {
    id: "other",
    label: "Other approved developer community",
    approved: true,
    intake: "approved intake with per-source rights check recorded",
    rightsBasis: "per-source approved rights record required before inclusion",
    maxRetentionDays: 365,
    maxExcerptChars: 800,
    permittedExcerptKinds: ["title", "body", "comment", "metadata"],
    researchOnly: false,
    liveCollectionPermitted: false,
  },
};

const iso = z.iso.datetime({ offset: true });
const id = z.string().min(1).max(160);

const excerptKindSchema = z.enum(EXCERPT_KINDS);
const sliceSchema = z.enum(SLICE_IDS);

export const excerptSchema = z.strictObject({
  kind: excerptKindSchema,
  text: z.string().min(1),
});
export type Excerpt = z.infer<typeof excerptSchema>;

export const rightsSchema = z.strictObject({
  status: z.enum(["permitted", "unknown", "denied"]),
  basis: z.string().min(1),
  permittedExcerptKinds: z.array(excerptKindSchema).min(1),
  maxExcerptChars: z.number().int().positive().max(10_000),
});
export type Rights = z.infer<typeof rightsSchema>;

export const retentionSchema = z.strictObject({
  retentionDays: z.number().int().positive(),
  deleteAfter: iso,
  sourceDeletedAt: iso.nullable(),
});
export type Retention = z.infer<typeof retentionSchema>;

export const labelProvenanceSchema = z.strictObject({
  kind: z.enum(["human-reviewed", "agent-label", "unlabeled"]),
  reviewerId: z.string().min(1).nullable(),
  model: z.string().min(1).nullable(),
  reviewedAt: iso.nullable(),
  blinded: z.boolean(),
});
export type LabelProvenance = z.infer<typeof labelProvenanceSchema>;

const caseFields = {
  id,
  source: z.string().min(1),
  threadId: id,
  parentId: id.nullable(),
  community: z.string().min(1),
  canonicalUrl: z.string().min(1),
  publishedAt: iso,
  collectedAt: iso,
  resolvedStatus: z.enum(RESOLVED_STATUSES),
  rights: rightsSchema,
  retention: retentionSchema,
  excerpts: z.array(excerptSchema),
  labelProvenance: labelProvenanceSchema,
  slices: z.array(sliceSchema),
  duplicateGroup: id.nullable().optional(),
  crossPostOf: id.nullable().optional(),
  relatedIds: z.array(id).optional(),
  privacy: z.literal("public-permitted"),
};

export const freshCaseSchema = z.strictObject({
  ...caseFields,
  corpus: z.literal("fresh"),
});
export const oldCaseSchema = z.strictObject({
  ...caseFields,
  corpus: z.literal("old"),
});
export type BenchmarkCase = z.infer<typeof freshCaseSchema>;
export type OldBenchmarkCase = z.infer<typeof oldCaseSchema>;
export type AnyBenchmarkCase = BenchmarkCase | OldBenchmarkCase;

const sourceKeySchema = z.strictObject({
  source: z.string().min(1),
  threadId: id,
});

export const exclusionSchema = z.strictObject({
  caseId: id.nullable(),
  sourceKey: sourceKeySchema.nullable(),
  reason: z.enum([
    "withdrawn",
    "rights-revoked",
    "privacy-deletion",
    "duplicate",
    "unapproved-source",
    "source-removed",
    "other",
  ]),
  note: z.string(),
  recordedAt: iso,
});
export type Exclusion = z.infer<typeof exclusionSchema>;

export const deletionSchema = z.strictObject({
  caseId: id.nullable(),
  sourceKey: sourceKeySchema.nullable(),
  requestedAt: iso,
  reason: z.enum([
    "withdrawn",
    "privacy-deletion",
    "rights-revocation",
    "source-removed",
    "other",
  ]),
  status: z.enum(["completed", "pending"]),
});
export type Deletion = z.infer<typeof deletionSchema>;

export const holdoutSchema = z.strictObject({
  target: z.literal(UNSEEN_TARGET),
  frozenIds: z.array(id),
});
export type Holdout = z.infer<typeof holdoutSchema>;

export const benchmarkManifestSchema = z.strictObject({
  type: z.literal(MANIFEST_TYPE),
  schemaVersion: z.literal(MANIFEST_VERSION),
  sourceRegistryVersion: z.literal(SOURCE_REGISTRY_VERSION),
  createdAt: iso,
  cases: z.array(freshCaseSchema),
  oldCases: z.array(oldCaseSchema),
  exclusions: z.array(exclusionSchema),
  deletions: z.array(deletionSchema),
  holdout: holdoutSchema,
});
export type BenchmarkManifest = z.infer<typeof benchmarkManifestSchema>;

export interface ManifestIssue {
  path: string;
  code: string;
  message: string;
}

export interface ManifestValidationResult {
  valid: boolean;
  manifest: BenchmarkManifest | null;
  issues: ManifestIssue[];
}

function pushIssue(issues: ManifestIssue[], pathName: string, code: string, message: string) {
  issues.push({ path: pathName, code, message });
}

function validateCaseSemantics(
  c: AnyBenchmarkCase,
  basePath: string,
  issues: ManifestIssue[],
): void {
  const policy = (SOURCE_REGISTRY as Record<string, SourcePolicy | undefined>)[c.source];
  if (!policy || !policy.approved) {
    pushIssue(issues, `${basePath}.source`, "unapproved-source", "source is not approved");
    return;
  }

  // Rights must be permitted, and excerpt permissions cannot exceed the
  // source registry's policy.
  if (c.rights.status !== "permitted") {
    pushIssue(
      issues,
      `${basePath}.rights.status`,
      "rights-not-permitted",
      "manifest rows require permitted rights",
    );
  }
  for (const kind of c.rights.permittedExcerptKinds) {
    if (!policy.permittedExcerptKinds.includes(kind)) {
      pushIssue(
        issues,
        `${basePath}.rights.permittedExcerptKinds`,
        "excerpt-kind-not-permitted",
        `source policy does not permit ${kind} excerpts`,
      );
    }
  }
  if (c.rights.maxExcerptChars > policy.maxExcerptChars) {
    pushIssue(
      issues,
      `${basePath}.rights.maxExcerptChars`,
      "excerpt-length-policy",
      "rights excerpt length exceeds source policy",
    );
  }
  for (let i = 0; i < c.excerpts.length; i += 1) {
    const excerpt = c.excerpts[i];
    const rowAllows = c.rights.permittedExcerptKinds.includes(excerpt.kind);
    const policyAllows = policy.permittedExcerptKinds.includes(excerpt.kind);
    if (!rowAllows || !policyAllows) {
      pushIssue(
        issues,
        `${basePath}.excerpts.${i}.kind`,
        "excerpt-not-permitted",
        "excerpt kind is not permitted for this row/source",
      );
    }
    if (excerpt.text.length > c.rights.maxExcerptChars) {
      pushIssue(
        issues,
        `${basePath}.excerpts.${i}.text`,
        "excerpt-too-long",
        "excerpt exceeds rights maxExcerptChars",
      );
    }
  }

  // Retention/deletion window.
  if (c.retention.retentionDays > policy.maxRetentionDays) {
    pushIssue(
      issues,
      `${basePath}.retention.retentionDays`,
      "retention-policy-exceeded",
      "retention exceeds source policy",
    );
  }
  const publishedMs = Date.parse(c.publishedAt);
  const collectedMs = Date.parse(c.collectedAt);
  if (publishedMs > collectedMs) {
    pushIssue(
      issues,
      `${basePath}.collectedAt`,
      "date-order-invalid",
      "collectedAt must not precede publishedAt",
    );
  }
  const deleteAfterMs = Date.parse(c.retention.deleteAfter);
  const latestAllowedMs = publishedMs + c.retention.retentionDays * 86_400_000;
  if (deleteAfterMs < publishedMs || deleteAfterMs > latestAllowedMs) {
    pushIssue(
      issues,
      `${basePath}.retention.deleteAfter`,
      "retention-window-invalid",
      "deleteAfter must fall within the retention window from publishedAt",
    );
  }

  // Label provenance must be internally consistent and explicit.
  const label = c.labelProvenance;
  if (label.kind === "human-reviewed") {
    if (!label.reviewerId || !label.reviewedAt || label.blinded !== true) {
      pushIssue(
        issues,
        `${basePath}.labelProvenance`,
        "label-provenance-invalid",
        "human-reviewed labels need reviewerId, reviewedAt, and blinded=true",
      );
    }
  } else if (label.kind === "agent-label") {
    if (!label.model || !label.reviewedAt || label.reviewerId !== null) {
      pushIssue(
        issues,
        `${basePath}.labelProvenance`,
        "label-provenance-invalid",
        "agent labels need model, reviewedAt, and no reviewerId",
      );
    }
  } else if (
    label.reviewerId !== null ||
    label.model !== null ||
    label.reviewedAt !== null
  ) {
    pushIssue(
      issues,
      `${basePath}.labelProvenance`,
      "label-provenance-invalid",
      "unlabeled rows must not carry reviewer/model/reviewedAt values",
    );
  }

  if (c.slices.includes("non-hn-skip") && c.source === "hacker-news") {
    pushIssue(
      issues,
      `${basePath}.slices`,
      "slice-source-mismatch",
      "hacker-news cannot be in the non-hn-skip slice",
    );
  }
}

function validateTarget(
  target: { caseId: string | null; sourceKey: { source: string; threadId: string } | null },
  basePath: string,
  issues: ManifestIssue[],
): void {
  if (!target.caseId && !target.sourceKey) {
    pushIssue(
      issues,
      basePath,
      "target-missing",
      "exclusions/deletions need a caseId or sourceKey",
    );
  }
}

export function validateBenchmarkManifest(input: unknown): ManifestValidationResult {
  const issues: ManifestIssue[] = [];
  const parsed = benchmarkManifestSchema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const pathName = issue.path.map(String).join(".");
      const code = pathName.endsWith("privacy")
        ? "private-material-not-permitted"
        : "schema-error";
      pushIssue(issues, pathName, code, issue.message);
    }
    return { valid: false, manifest: null, issues };
  }
  const manifest = parsed.data;

  const seenIds = new Set<string>();
  let duplicateFreshId = false;
  for (let i = 0; i < manifest.cases.length; i += 1) {
    const c = manifest.cases[i];
    const basePath = `cases.${i}`;
    if (seenIds.has(c.id)) {
      duplicateFreshId = true;
      pushIssue(issues, `${basePath}.id`, "duplicate-id", "duplicate case id");
    }
    seenIds.add(c.id);
    validateCaseSemantics(c, basePath, issues);
  }
  const freshIds = new Set(manifest.cases.map((c) => c.id));
  const oldIds = new Set<string>();
  for (let i = 0; i < manifest.oldCases.length; i += 1) {
    const c = manifest.oldCases[i];
    const basePath = `oldCases.${i}`;
    if (oldIds.has(c.id) || freshIds.has(c.id)) {
      pushIssue(
        issues,
        `${basePath}.id`,
        freshIds.has(c.id) ? "old-case-overlap" : "duplicate-id",
        freshIds.has(c.id)
          ? "old case id must not overlap fresh target cases"
          : "duplicate old case id",
      );
    }
    oldIds.add(c.id);
    validateCaseSemantics(c, basePath, issues);
  }

  for (let i = 0; i < manifest.exclusions.length; i += 1) {
    validateTarget(manifest.exclusions[i], `exclusions.${i}`, issues);
  }
  for (let i = 0; i < manifest.deletions.length; i += 1) {
    const d = manifest.deletions[i];
    validateTarget(d, `deletions.${i}`, issues);
    if (d.status !== "completed") continue;
    const stillPresent =
      (d.caseId !== null && freshIds.has(d.caseId)) ||
      (d.sourceKey !== null &&
        manifest.cases.some(
          (c) => c.source === d.sourceKey!.source && c.threadId === d.sourceKey!.threadId,
        ));
    if (stillPresent) {
      pushIssue(
        issues,
        `deletions.${i}`,
        "deleted-case-present",
        "a completed deletion still appears in manifest cases",
      );
    }
  }

  const frozen = manifest.holdout.frozenIds;
  const frozenUnique = new Set<string>();
  for (const frozenId of frozen) {
    if (frozenUnique.has(frozenId)) {
      pushIssue(
        issues,
        "holdout.frozenIds",
        "holdout-duplicate-id",
        `duplicate frozen id ${frozenId}`,
      );
    }
    frozenUnique.add(frozenId);
    if (!freshIds.has(frozenId)) {
      pushIssue(
        issues,
        "holdout.frozenIds",
        "holdout-unknown-id",
        `frozen id ${frozenId} is not a fresh case`,
      );
    }
  }
  if (!duplicateFreshId) {
    for (const leaked of findGroupLeakage(manifest.cases, frozen)) {
      pushIssue(
        issues,
        "holdout.frozenIds",
        "holdout-group-leakage",
        `related group spans holdout boundary: ${leaked.join(",")}`,
      );
    }
  }
  if (manifest.cases.length >= manifest.holdout.target) {
    if (frozenUnique.size < manifest.holdout.target) {
      pushIssue(
        issues,
        "holdout.frozenIds",
        "holdout-insufficient",
        "holdout has fewer frozen cases than the target",
      );
    } else {
      const recomputed = freezeNewest(manifest.cases, manifest.holdout.target).frozenIds;
      const same =
        recomputed.length === frozen.length &&
        recomputed.every((frozenId) => frozenUnique.has(frozenId));
      if (!same) {
        pushIssue(
          issues,
          "holdout.frozenIds",
          "holdout-not-newest",
          "frozen ids are not the deterministic newest grouped split",
        );
      }
    }
  }

  return { valid: issues.length === 0, manifest, issues };
}

export function assertValidManifest(input: unknown): BenchmarkManifest {
  const result = validateBenchmarkManifest(input);
  if (!result.valid || !result.manifest) {
    const summary = result.issues.map((i) => `${i.code}@${i.path}`).join(", ");
    throw new Error(`benchmark-manifest: invalid manifest (${summary})`);
  }
  return result.manifest;
}

export interface PrivateArtifactDeclaration {
  path: string;
  storage: "outside-git" | "in-git" | string;
}

export interface PrivateMaterialViolationsInput {
  privateArtifacts?: PrivateArtifactDeclaration[];
}

export interface PrivateMaterialContext {
  repoRoot: string;
  trackedFiles?: string[];
}

function normalizeTracked(file: string): string {
  return file.replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * Guard that private review material (raw posts, agent notes, spot-check keys)
 * is declared outside git and never appears as a tracked path.
 */
export function findPrivateMaterialViolations(
  input: PrivateMaterialViolationsInput,
  context: PrivateMaterialContext,
): ManifestIssue[] {
  const issues: ManifestIssue[] = [];
  const tracked = new Set((context.trackedFiles ?? []).map(normalizeTracked));
  const artifacts = input.privateArtifacts ?? [];
  for (let i = 0; i < artifacts.length; i += 1) {
    const artifact = artifacts[i];
    const basePath = `privateArtifacts.${i}`;
    if (artifact.storage !== "outside-git") {
      pushIssue(
        issues,
        `${basePath}.storage`,
        "private-material-storage-invalid",
        "private material must be declared outside-git",
      );
    }
    const resolved = path.resolve(context.repoRoot, artifact.path);
    const rel = path.relative(context.repoRoot, resolved).replace(/\\/g, "/");
    const inside = rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
    if (inside) {
      pushIssue(
        issues,
        `${basePath}.path`,
        "private-material-inside-git",
        "private material path resolves inside the repository",
      );
    }
    const trackedPath = normalizeTracked(path.isAbsolute(artifact.path) ? rel : artifact.path);
    if (tracked.has(trackedPath)) {
      pushIssue(
        issues,
        `${basePath}.path`,
        "private-material-tracked",
        "private material path is tracked by git",
      );
    }
  }
  return issues;
}
