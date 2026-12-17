import { describe, expect, it } from "vitest";
import {
  MANIFEST_TYPE,
  MANIFEST_VERSION,
  SOURCE_REGISTRY,
  SOURCE_REGISTRY_VERSION,
  findPrivateMaterialViolations,
  validateBenchmarkManifest,
} from "@/lib/eval/benchmark-manifest";
import {
  DELETE_AFTER,
  T0,
  T1,
  T2,
  isoDaysAfter,
  makeCase,
  makeManifest,
  makeOldCase,
} from "./helpers/eval-fixtures";

function codes(input: unknown): string[] {
  return validateBenchmarkManifest(input).issues.map((issue) => issue.code);
}

describe("versioned benchmark manifest", () => {
  it("accepts a complete synthetic manifest with every required field", () => {
    const result = validateBenchmarkManifest(makeManifest());
    expect(result.valid).toBe(true);
    expect(result.manifest?.type).toBe(MANIFEST_TYPE);
    expect(result.manifest?.schemaVersion).toBe(MANIFEST_VERSION);
    expect(result.manifest?.sourceRegistryVersion).toBe(SOURCE_REGISTRY_VERSION);
  });

  it("requires a version, type, and all source/rights/retention/thread/label fields", () => {
    const base = makeManifest();
    const { type: _type, ...noType } = base;
    expect(validateBenchmarkManifest(noType).valid).toBe(false);
    const { schemaVersion: _version, ...noVersion } = base;
    expect(validateBenchmarkManifest(noVersion).valid).toBe(false);

    const missingFields = [
      "source",
      "rights",
      "retention",
      "publishedAt",
      "threadId",
      "parentId",
      "community",
      "resolvedStatus",
      "excerpts",
      "labelProvenance",
    ] as const;
    for (const field of missingFields) {
      const c = makeCase() as Record<string, unknown>;
      delete c[field];
      const result = validateBenchmarkManifest(
        makeManifest({ cases: [c as never] }),
      );
      expect(result.valid, `missing ${field}`).toBe(false);
    }
  });

  it("pins the approved source registry with rights and retention policies", () => {
    expect(Object.keys(SOURCE_REGISTRY).sort()).toEqual([
      "devto",
      "github-discussions",
      "hacker-news",
      "other",
      "reddit",
      "stackoverflow",
      "x",
    ]);
    expect(SOURCE_REGISTRY["hacker-news"].researchOnly).toBe(true);
    expect(SOURCE_REGISTRY["hacker-news"].liveCollectionPermitted).toBe(false);
    for (const policy of Object.values(SOURCE_REGISTRY)) {
      expect(policy.approved).toBe(true);
      expect(policy.liveCollectionPermitted).toBe(false);
      expect(policy.rightsBasis.length).toBeGreaterThan(0);
      expect(policy.maxRetentionDays).toBeGreaterThan(0);
    }
  });

  it.each(["alexandria", "linkedin", "scraped-forum", "unknown-source"])(
    "rejects unapproved source %s",
    (source) => {
      const result = validateBenchmarkManifest(
        makeManifest({ cases: [makeCase({ source })] }),
      );
      expect(result.valid).toBe(false);
      expect(result.issues.map((i) => i.code)).toContain("unapproved-source");
    },
  );

  it("rejects unknown rights status, denied rights and excerpts outside permitted kinds", () => {
    expect(
      codes(
        makeManifest({
          cases: [
            makeCase({
              rights: { ...makeCase().rights, status: "unknown" },
            }),
          ],
        }),
      ),
    ).toContain("rights-not-permitted");

    expect(
      codes(
        makeManifest({
          cases: [
            makeCase({
              rights: { ...makeCase().rights, status: "denied" },
            }),
          ],
        }),
      ),
    ).toContain("rights-not-permitted");

    expect(
      codes(
        makeManifest({
          cases: [
            makeCase({
              excerpts: [{ kind: "comment", text: "not permitted by row rights" }],
            }),
          ],
        }),
      ),
    ).toContain("excerpt-not-permitted");

    expect(
      codes(
        makeManifest({
          cases: [
            makeCase({
              excerpts: [{ kind: "body", text: "x".repeat(281) }],
            }),
          ],
        }),
      ),
    ).toContain("excerpt-too-long");
  });

  it("enforces HN research-only excerpts while allowing titles and metadata", () => {
    const hnTitle = makeManifest({
      cases: [
        makeCase({
          source: "hacker-news",
          rights: {
            status: "permitted",
            basis: "research-only fixture",
            permittedExcerptKinds: ["title", "metadata"],
            maxExcerptChars: 200,
          },
          excerpts: [{ kind: "title", text: "Synthetic HN title" }],
        }),
      ],
    });
    expect(validateBenchmarkManifest(hnTitle).valid).toBe(true);

    const hnBody = makeManifest({
      cases: [
        makeCase({
          source: "hacker-news",
          rights: {
            status: "permitted",
            basis: "research-only fixture",
            permittedExcerptKinds: ["title", "body", "metadata"],
            maxExcerptChars: 200,
          },
          excerpts: [{ kind: "body", text: "Synthetic HN body excerpt" }],
        }),
      ],
    });
    expect(validateBenchmarkManifest(hnBody).valid).toBe(false);
  });

  it("validates retention/deletion windows and date ordering", () => {
    expect(
      codes(
        makeManifest({
          cases: [
            makeCase({
              retention: {
                retentionDays: 5000,
                deleteAfter: isoDaysAfter(T0, 5000),
                sourceDeletedAt: null,
              },
            }),
          ],
        }),
      ),
    ).toContain("retention-policy-exceeded");

    expect(
      codes(
        makeManifest({
          cases: [
            makeCase({
              retention: {
                retentionDays: 30,
                deleteAfter: isoDaysAfter(T0, 31),
                sourceDeletedAt: null,
              },
            }),
          ],
        }),
      ),
    ).toContain("retention-window-invalid");

    expect(
      codes(
        makeManifest({
          cases: [
            makeCase({
              publishedAt: T1,
              collectedAt: T0,
              retention: {
                retentionDays: 365,
                deleteAfter: isoDaysAfter(T1, 365),
                sourceDeletedAt: null,
              },
            }),
          ],
        }),
      ),
    ).toContain("date-order-invalid");
  });

  it("validates label provenance and keeps agent labels distinct from humans", () => {
    const agent = makeManifest({
      cases: [
        makeCase({
          labelProvenance: {
            kind: "agent-label",
            reviewerId: null,
            model: "synthetic-agent-model",
            reviewedAt: T2,
            blinded: true,
          },
        }),
      ],
    });
    expect(validateBenchmarkManifest(agent).valid).toBe(true);

    const badHuman = makeManifest({
      cases: [
        makeCase({
          labelProvenance: {
            kind: "human-reviewed",
            reviewerId: null,
            model: null,
            reviewedAt: T2,
            blinded: true,
          },
        }),
      ],
    });
    expect(codes(badHuman)).toContain("label-provenance-invalid");

    const unblindedHuman = makeManifest({
      cases: [
        makeCase({
          labelProvenance: {
            kind: "human-reviewed",
            reviewerId: "synthetic-reviewer-1",
            model: null,
            reviewedAt: T2,
            blinded: false,
          },
        }),
      ],
    });
    expect(codes(unblindedHuman)).toContain("label-provenance-invalid");

    const agentWithReviewer = makeManifest({
      cases: [
        makeCase({
          labelProvenance: {
            kind: "agent-label",
            reviewerId: "synthetic-reviewer-1",
            model: "synthetic-agent-model",
            reviewedAt: T2,
            blinded: true,
          },
        }),
      ],
    });
    expect(codes(agentWithReviewer)).toContain("label-provenance-invalid");
  });

  it("rejects private material in a git-tracked manifest and guards private paths outside git", () => {
    expect(
      codes(
        makeManifest({
          cases: [makeCase({ privacy: "private" as never })],
        }),
      ),
    ).toContain("private-material-not-permitted");

    expect(
      findPrivateMaterialViolations(
        {
          privateArtifacts: [
            { path: "private/spot-checks.json", storage: "outside-git" },
          ],
        },
        {
          repoRoot: "/home/exedev/work/worktrees/issue-144-benchmark-manifest",
          trackedFiles: ["private/spot-checks.json"],
        },
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "private-material-inside-git" }),
        expect.objectContaining({ code: "private-material-tracked" }),
      ]),
    );

    expect(
      findPrivateMaterialViolations(
        {
          privateArtifacts: [
            { path: "/home/exedev/private/spot-checks.json", storage: "outside-git" },
          ],
        },
        {
          repoRoot: "/home/exedev/work/worktrees/issue-144-benchmark-manifest",
          trackedFiles: [],
        },
      ),
    ).toEqual([]);

    expect(
      findPrivateMaterialViolations(
        {
          privateArtifacts: [
            { path: "/tmp/opencode/review.json", storage: "in-git" as never },
          ],
        },
        {
          repoRoot: "/home/exedev/work/worktrees/issue-144-benchmark-manifest",
          trackedFiles: [],
        },
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "private-material-storage-invalid" }),
      ]),
    );
  });

  it("keeps old cases strictly separate from fresh target cases", () => {
    expect(
      codes(
        makeManifest({
          cases: [makeCase({ id: "shared-id" })],
          oldCases: [makeOldCase({ id: "shared-id" })],
        }),
      ),
    ).toContain("old-case-overlap");

    expect(
      codes(
        makeManifest({
          cases: [makeCase({ id: "dup" }), makeCase({ id: "dup" })],
        }),
      ),
    ).toContain("duplicate-id");
  });

  it("rejects non-HN-skip slice on hacker-news", () => {
    const result = validateBenchmarkManifest(
      makeManifest({
        cases: [
          makeCase({
            source: "hacker-news",
            slices: ["non-hn-skip"],
            rights: {
              status: "permitted",
              basis: "research-only fixture",
              permittedExcerptKinds: ["title", "metadata"],
              maxExcerptChars: 200,
            },
            excerpts: [{ kind: "title", text: "Synthetic HN title" }],
          }),
        ],
      }),
    );
    expect(result.valid).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("slice-source-mismatch");
  });

  it("validates holdout membership and rejects groups split across the holdout boundary", () => {
    const missing = validateBenchmarkManifest(
      makeManifest({ holdout: { target: 80, frozenIds: ["not-a-case"] } }),
    );
    expect(missing.issues.map((i) => i.code)).toContain("holdout-unknown-id");

    const cases = [
      makeCase({ id: "fresh-1", duplicateGroup: "dup-1" }),
      makeCase({ id: "fresh-2", duplicateGroup: "dup-1" }),
    ];
    const split = validateBenchmarkManifest(
      makeManifest({ cases, holdout: { target: 80, frozenIds: ["fresh-1"] } }),
    );
    expect(split.issues.map((i) => i.code)).toContain("holdout-group-leakage");
  });

  it("rejects a manifest that still contains a case recorded as deleted", () => {
    const result = validateBenchmarkManifest(
      makeManifest({
        cases: [makeCase({ id: "delete-me" })],
        deletions: [
          {
            caseId: "delete-me",
            sourceKey: null,
            requestedAt: T2,
            reason: "privacy-deletion",
            status: "completed",
          },
        ],
      }),
    );
    expect(result.valid).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("deleted-case-present");
  });

  it("preserves deleteAfter relative to the published date when retention is valid", () => {
    const valid = makeManifest({
      cases: [
        makeCase({
          publishedAt: T0,
          collectedAt: T1,
          retention: {
            retentionDays: 365,
            deleteAfter: DELETE_AFTER,
            sourceDeletedAt: null,
          },
        }),
      ],
    });
    expect(validateBenchmarkManifest(valid).valid).toBe(true);
  });
});
