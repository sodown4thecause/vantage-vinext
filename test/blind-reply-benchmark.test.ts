import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import {
  BlindBenchmarkValidationError,
  assertOutsideRepository,
  assertPackIsBlind,
  auditBlindBenchmark,
  baselinePredictions,
  buildBlindPack,
  canonicalPermalink,
  scoreBlindPack,
  validateBlindBenchmark,
  validatePredictions,
  type BlindPackKey,
  type BlindPredictionEnvelope,
  type PredictionStrategy,
} from "@/lib/eval/blind-reply-benchmark";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = resolve(here, "..");
const fixturePath = join(here, "fixtures", "eval", "blind-reply-synthetic.json");
const provenancePath = join(here, "fixtures", "eval", "blind-reply-synthetic-provenance.json");
const corpusFixture = JSON.parse(readFileSync(fixturePath, "utf8")) as Record<string, unknown>;
const provenanceFixture = JSON.parse(readFileSync(provenancePath, "utf8")) as Record<string, unknown>;

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function clone<T>(value: T): T {
  return structuredClone(value);
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "blind-benchmark-"));
  tempDirs.push(dir);
  return dir;
}

function perfectPredictions(key: BlindPackKey): BlindPredictionEnvelope {
  return {
    packId: key.packId,
    predictions: Object.entries(key.threads).map(([threadId, thread]) => ({
      threadId,
      shouldReply: thread.answer.shouldReply,
      skipReason: thread.answer.skipReason,
      bestReplyId: thread.answer.bestCandidateId,
      worstReplyId: thread.answer.worstCandidateId,
      tie: thread.answer.tie,
    })),
  };
}

function expectIssue(fn: () => unknown, code: string): void {
  try {
    fn();
    throw new Error(`expected validation issue ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(BlindBenchmarkValidationError);
    const issues = (error as BlindBenchmarkValidationError).issues;
    expect(issues.map((issue) => issue.code)).toContain(code);
  }
}

describe("blind reply benchmark validation", () => {
  it("accepts the synthetic fixture and reports aggregate counts only", () => {
    const validated = validateBlindBenchmark(corpusFixture, provenanceFixture);
    expect(validated.corpus.threads).toHaveLength(9);

    const audit = auditBlindBenchmark(corpusFixture, provenanceFixture);
    expect(audit.totalThreads).toBe(9);
    expect(audit.bySplit).toEqual({ train: 4, holdout: 5 });
    expect(audit.byPlatform).toMatchObject({ x: 2, reddit: 4, hn: 2, devto: 1 });
    expect(audit.answerDistribution.hnThreads).toBe(2);
    expect(audit.answerDistribution.ties).toBe(2);
    expect(audit.answerDistribution.alternateWinners).toBe(2);
    expect(audit.answerDistribution.traps).toBe(2);
    expect(audit.answerDistribution.nearTies).toBe(2);
    expect(audit.answerDistribution.nonHnSkip).toBe(2);
    // No original IDs, URLs, handles, notes or source text in the audit.
    const serialized = JSON.stringify(audit);
    expect(serialized).not.toContain("SRC_H1");
    expect(serialized).not.toContain("PRIVATE_NOTE_SENTINEL");
    expect(serialized).not.toContain("https://");
  });

  it("canonicalizes aliases and strips tracking metadata", () => {
    expect(canonicalPermalink("https://twitter.com/a/status/123?s=20&utm_source=x#frag")).toBe(
      "https://x.com/status/123",
    );
    expect(canonicalPermalink("https://www.x.com/a/status/123/")).toBe("https://x.com/status/123");
    expect(
      canonicalPermalink("https://old.reddit.com/r/dev/comments/abc123/slug/?utm_medium=share"),
    ).toBe("https://reddit.com/comments/abc123");
    expect(canonicalPermalink("https://news.ycombinator.com/item?id=42&utm_source=x")).toBe(
      "https://news.ycombinator.com/item?id=42",
    );
    expect(canonicalPermalink("https://dev.to/example/post?utm_medium=feed&b=2&a=1")).toBe(
      "https://dev.to/example/post?a=1&b=2",
    );
  });

  it("rejects duplicate canonical threads and duplicate candidate ids", () => {
    const duplicateThread = clone(corpusFixture);
    const threads = duplicateThread.threads as Array<Record<string, unknown>>;
    const alias = clone(threads[0]!) as Record<string, unknown>;
    alias.id = "SRC_DUP";
    alias.permalink = "https://twitter.com/example/status/1001?utm_source=alias";
    threads.push(alias);
    expectIssue(
      () => validateBlindBenchmark(duplicateThread, provenanceFixture),
      "duplicate_canonical_permalink",
    );

    const duplicateCandidate = clone(corpusFixture);
    const first = (duplicateCandidate.threads as Array<Record<string, unknown>>)[0]!;
    const candidates = first.candidates as Array<Record<string, unknown>>;
    candidates[1]!.id = candidates[0]!.id;
    expectIssue(
      () => validateBlindBenchmark(duplicateCandidate, provenanceFixture),
      "duplicate_candidate_id",
    );
  });

  it("rejects broken answer keys and tie alternates", () => {
    const missingBest = clone(corpusFixture);
    const answer = (missingBest.threads as Array<Record<string, unknown>>)[0]!.answerKey as Record<
      string,
      unknown
    >;
    answer.bestReplyId = "NOT_A_CANDIDATE";
    expectIssue(() => validateBlindBenchmark(missingBest, provenanceFixture), "unknown_best_candidate");

    const tieWithoutAlternate = clone(corpusFixture);
    const tieAnswer = (tieWithoutAlternate.threads as Array<Record<string, unknown>>)[1]!
      .answerKey as Record<string, unknown>;
    tieAnswer.tieAlternates = [];
    expectIssue(
      () => validateBlindBenchmark(tieWithoutAlternate, provenanceFixture),
      "tie_requires_alternate",
    );

    const alternateNotCandidate = clone(corpusFixture);
    const altAnswer = (alternateNotCandidate.threads as Array<Record<string, unknown>>)[1]!
      .answerKey as Record<string, unknown>;
    altAnswer.tieAlternates = ["UNKNOWN_CANDIDATE"];
    expectIssue(
      () => validateBlindBenchmark(alternateNotCandidate, provenanceFixture),
      "unknown_tie_alternate",
    );

    const worstEqualsBest = clone(corpusFixture);
    const worstAnswer = (worstEqualsBest.threads as Array<Record<string, unknown>>)[0]!
      .answerKey as Record<string, unknown>;
    worstAnswer.worstReplyId = "SRC_H1_C1";
    expectIssue(
      () => validateBlindBenchmark(worstEqualsBest, provenanceFixture),
      "best_equals_worst",
    );

    const hnSurface = clone(corpusFixture);
    const hnAnswer = (hnSurface.threads as Array<Record<string, unknown>>)[3]!.answerKey as Record<
      string,
      unknown
    >;
    hnAnswer.shouldReply = true;
    hnAnswer.skipReason = null;
    hnAnswer.bestReplyId = "SRC_H4_C1";
    expectIssue(() => validateBlindBenchmark(hnSurface, provenanceFixture), "hn_must_be_research_only");
  });

  it("rejects split membership errors and train/holdout collisions", () => {
    const overlapping = clone(provenanceFixture) as {
      split: { train: { ids: string[] }; holdout: { ids: string[] } };
    };
    overlapping.split.holdout.ids[0] = overlapping.split.train.ids[0]!;
    expectIssue(
      () => validateBlindBenchmark(corpusFixture, overlapping),
      "split_overlap",
    );

    const unknown = clone(provenanceFixture) as {
      split: { train: { ids: string[] }; holdout: { ids: string[] } };
    };
    unknown.split.holdout.ids.push("UNKNOWN_THREAD");
    expectIssue(() => validateBlindBenchmark(corpusFixture, unknown), "unknown_split_thread");

    const missing = clone(provenanceFixture) as {
      split: { train: { ids: string[] }; holdout: { ids: string[] } };
    };
    missing.split.holdout.ids.pop();
    expectIssue(() => validateBlindBenchmark(corpusFixture, missing), "unassigned_thread");

    const parentCollision = clone(corpusFixture);
    const holdout = (parentCollision.threads as Array<Record<string, unknown>>).find(
      (t) => t.id === "SRC_H1",
    )!;
    holdout.parentId = "SRC_T1";
    expectIssue(
      () => validateBlindBenchmark(parentCollision, provenanceFixture),
      "split_parent_collision",
    );

    const contentCollision = clone(corpusFixture);
    const holdoutBody = (contentCollision.threads as Array<Record<string, unknown>>).find(
      (t) => t.id === "SRC_H1",
    )!;
    const trainBody = (contentCollision.threads as Array<Record<string, unknown>>).find(
      (t) => t.id === "SRC_T1",
    )!;
    holdoutBody.title = trainBody.title;
    holdoutBody.body = trainBody.body;
    expectIssue(
      () => validateBlindBenchmark(contentCollision, provenanceFixture),
      "split_content_collision",
    );
  });
});

describe("blind pack generation", () => {
  it("strips original IDs, labels, metrics, archetypes, URLs, handles and notes", () => {
    const validated = validateBlindBenchmark(corpusFixture, provenanceFixture);
    const { pack, key } = buildBlindPack(validated, {
      split: "holdout",
      seed: 42,
      secret: "test-secret-0123456789abcdef",
    });

    const serialized = JSON.stringify(pack);
    for (const sentinel of [
      "SRC_H1",
      "SRC_H1_C1",
      "PRIVATE_AUTHOR_SENTINEL",
      "PRIVATE_HANDLE_SENTINEL",
      "PRIVATE_NOTE_SENTINEL",
      "low_effort_slop",
      "helpful",
      "9999",
      "likes",
      "views",
      "answerKey",
      "bestReplyId",
      "shouldReply",
      "tieAlternates",
      "nearTie",
      "https://x.com/example/status/1001",
      "old.reddit.com",
      "utm_source",
    ]) {
      expect(serialized).not.toContain(sentinel);
    }
    expect(pack.split).toBe("holdout");
    expect(pack.threads).toHaveLength(5);
    expect(Object.keys(pack.threads[0]!)).toEqual(
      expect.arrayContaining(["id", "platform", "community", "body", "candidates"]),
    );
    for (const thread of pack.threads) {
      expect(thread.id.startsWith("t_")).toBe(true);
      expect(["title", "body", "candidates", "id", "platform", "community"].includes("body")).toBe(
        true,
      );
      for (const candidate of thread.candidates) {
        expect(candidate.id.startsWith("c_")).toBe(true);
        expect(Object.keys(candidate).sort()).toEqual(["id", "text"]);
      }
    }
    // The key is the separate reversible mapping and carries answers.
    const keyThreads = Object.values(key.threads);
    expect(keyThreads).toHaveLength(5);
    expect(keyThreads.some((thread) => thread.originalId === "SRC_H1")).toBe(true);
    expect(pack.packId).toBe(key.packId);
  });

  it("is invariant to source ordering but changes with pack seed/secret", () => {
    const validated = validateBlindBenchmark(corpusFixture, provenanceFixture);
    const options = { split: "holdout" as const, seed: 7, secret: "order-invariance-secret" };
    const first = buildBlindPack(validated, options);

    const reversed = clone(corpusFixture);
    (reversed.threads as unknown[]).reverse();
    for (const thread of reversed.threads as Array<Record<string, unknown>>) {
      (thread.candidates as unknown[]).reverse();
    }
    const reorderedValidated = validateBlindBenchmark(reversed, provenanceFixture);
    const second = buildBlindPack(reorderedValidated, options);
    expect(second).toEqual(first);

    const other = buildBlindPack(validated, { ...options, secret: "a-different-pack-secret" });
    expect(other.pack.packId).not.toBe(first.pack.packId);
    expect(other.pack.threads.map((t) => t.id)).not.toEqual(first.pack.threads.map((t) => t.id));
    expect(other.key.threads).not.toEqual(first.key.threads);
  });

  it("refuses a pack containing metadata or original IDs", () => {
    const validated = validateBlindBenchmark(corpusFixture, provenanceFixture);
    const { pack } = buildBlindPack(validated, {
      split: "holdout",
      seed: 1,
      secret: "leak-check-secret-0123456789",
    });
    expect(() => assertPackIsBlind(pack, validated.corpus)).not.toThrow();

    const leaked = clone(pack) as unknown as { threads: Array<Record<string, unknown>> };
    (leaked.threads[0] as Record<string, unknown>).notes = "PRIVATE_NOTE_SENTINEL";
    expect(() => assertPackIsBlind(leaked as never, validated.corpus)).toThrow(
      BlindBenchmarkValidationError,
    );
    const leakedId = clone(pack) as unknown as { threads: Array<Record<string, unknown>> };
    (leakedId.threads[0] as Record<string, unknown>).sourceId = "SRC_H1";
    expect(() => assertPackIsBlind(leakedId as never, validated.corpus)).toThrow(
      BlindBenchmarkValidationError,
    );
  });
});

describe("blind benchmark scoring", () => {
  const validated = validateBlindBenchmark(corpusFixture, provenanceFixture);
  const { pack, key } = buildBlindPack(validated, {
    split: "holdout",
    seed: 42,
    secret: "scoring-secret-0123456789ab",
  });

  it("reports ratios with explicit numerators/denominators and undefined as null", () => {
    const report = scoreBlindPack({ pack, key, predictions: perfectPredictions(key) });
    expect(report.metrics.gateDecisionAccuracy).toEqual({ numerator: 5, denominator: 5, value: 1 });
    expect(report.metrics.surfacePrecision).toEqual({ numerator: 3, denominator: 3, value: 1 });
    expect(report.metrics.surfaceRecall).toEqual({ numerator: 3, denominator: 3, value: 1 });
    expect(report.metrics.nonHnSkipRecall).toEqual({ numerator: 1, denominator: 1, value: 1 });
    expect(report.metrics.hnPolicy).toEqual({ numerator: 1, denominator: 1, value: 1 });
    expect(report.metrics.replySelection).toEqual({ numerator: 3, denominator: 3, value: 1 });
    expect(report.metrics.tieHandling).toEqual({ numerator: 1, denominator: 1, value: 1 });
    expect(report.metrics.trapDecisionAccuracy).toEqual({ numerator: 1, denominator: 1, value: 1 });
    expect(report.metrics.nearTieReplySelection).toEqual({ numerator: 1, denominator: 1, value: 1 });
    expect(report.metrics.alternateWinnerSelection).toEqual({ numerator: 1, denominator: 1, value: 1 });
    expect(report.byPlatform.reddit).toBeDefined();
    expect(report.byPlatform.devto).toBeDefined();

    // A corpus slice with no members must be undefined (null), never zero.
    const noTraps = clone(corpusFixture);
    for (const thread of noTraps.threads as Array<Record<string, unknown>>) {
      const answer = thread.answerKey as Record<string, unknown>;
      answer.trap = false;
      answer.nearTie = false;
      answer.tie = false;
      answer.tieAlternates = [];
    }
    const v2 = validateBlindBenchmark(noTraps, provenanceFixture);
    const built2 = buildBlindPack(v2, { split: "holdout", seed: 9, secret: "no-slice-secret-0123456789" });
    const report2 = scoreBlindPack({
      pack: built2.pack,
      key: built2.key,
      predictions: perfectPredictions(built2.key),
    });
    expect(report2.metrics.trapDecisionAccuracy).toEqual({ numerator: 0, denominator: 0, value: null });
    expect(report2.metrics.nearTieReplySelection).toEqual({ numerator: 0, denominator: 0, value: null });
    expect(report2.metrics.tieHandling).toEqual({ numerator: 0, denominator: 0, value: null });
  });

  it("accepts alternate winners and tie predictions as correct reply selection", () => {
    const predictions = perfectPredictions(key);
    const tieThreadEntry = Object.entries(key.threads).find(([, t]) => t.originalId === "SRC_H2")!;
    const [tieId, tieThread] = tieThreadEntry;
    const alternateId = tieThread.answer.tieAlternateCandidateIds[0]!;

    const alternate = clone(predictions);
    const altRecord = alternate.predictions.find((p) => p.threadId === tieId)!;
    altRecord.tie = false;
    altRecord.bestReplyId = alternateId;
    const altReport = scoreBlindPack({ pack, key, predictions: alternate });
    expect(altReport.metrics.replySelection.value).toBe(1);
    expect(altReport.metrics.alternateWinnerSelection.value).toBe(1);

    const tied = clone(predictions);
    const tiedRecord = tied.predictions.find((p) => p.threadId === tieId)!;
    tiedRecord.tie = true;
    tiedRecord.bestReplyId = null;
    const tiedReport = scoreBlindPack({ pack, key, predictions: tied });
    expect(tiedReport.metrics.replySelection.value).toBe(1);
    expect(tiedReport.metrics.tieHandling.value).toBe(1);
  });

  it("is invariant to prediction order and source relabelling", () => {
    const perfect = perfectPredictions(key);
    const baseReport = scoreBlindPack({ pack, key, predictions: perfect });
    const shuffled = clone(perfect);
    shuffled.predictions.reverse();
    const shuffledReport = scoreBlindPack({ pack, key, predictions: shuffled });
    expect(shuffledReport.metrics).toEqual(baseReport.metrics);
    expect(shuffledReport.baselines).toEqual(baseReport.baselines);

    const rename = new Map<string, string>([
      ["SRC_H1", "RENAMED_H1"],
      ["SRC_H2", "RENAMED_H2"],
      ["SRC_H3", "RENAMED_H3"],
      ["SRC_H4", "RENAMED_H4"],
      ["SRC_H5", "RENAMED_H5"],
      ["SRC_T1", "RENAMED_T1"],
      ["SRC_T2", "RENAMED_T2"],
      ["SRC_T3", "RENAMED_T3"],
      ["SRC_T4", "RENAMED_T4"],
      ["SRC_H1_C1", "RC_H1_1"],
      ["SRC_H1_C2", "RC_H1_2"],
      ["SRC_H1_C3", "RC_H1_3"],
      ["SRC_H2_C1", "RC_H2_1"],
      ["SRC_H2_C2", "RC_H2_2"],
      ["SRC_H2_C3", "RC_H2_3"],
      ["SRC_H3_C1", "RC_H3_1"],
      ["SRC_H3_C2", "RC_H3_2"],
      ["SRC_H4_C1", "RC_H4_1"],
      ["SRC_H4_C2", "RC_H4_2"],
      ["SRC_H5_C1", "RC_H5_1"],
      ["SRC_H5_C2", "RC_H5_2"],
      ["SRC_T1_C1", "RC_T1_1"],
      ["SRC_T1_C2", "RC_T1_2"],
      ["SRC_T2_C1", "RC_T2_1"],
      ["SRC_T2_C2", "RC_T2_2"],
      ["SRC_T2_C3", "RC_T2_3"],
      ["SRC_T3_C1", "RC_T3_1"],
      ["SRC_T3_C2", "RC_T3_2"],
      ["SRC_T4_C1", "RC_T4_1"],
      ["SRC_T4_C2", "RC_T4_2"],
    ]);
    const renamed = JSON.parse(
      JSON.stringify(corpusFixture).replace(/SRC_[A-Z0-9]+/g, (match) => rename.get(match) ?? match),
    ) as Record<string, unknown>;
    const renamedProv = JSON.parse(
      JSON.stringify(provenanceFixture).replace(/SRC_[A-Z0-9]+/g, (match) => rename.get(match) ?? match),
    ) as Record<string, unknown>;
    const vRenamed = validateBlindBenchmark(renamed, renamedProv);
    const builtRenamed = buildBlindPack(vRenamed, {
      split: "holdout",
      seed: 42,
      secret: "scoring-secret-0123456789ab",
    });
    const reportRenamed = scoreBlindPack({
      pack: builtRenamed.pack,
      key: builtRenamed.key,
      predictions: perfectPredictions(builtRenamed.key),
    });
    expect(reportRenamed.metrics).toEqual(baseReport.metrics);
  });

  it("rejects malformed, duplicate, missing, unknown and key-mismatched predictions", () => {
    const perfect = perfectPredictions(key);
    const duplicate = clone(perfect);
    duplicate.predictions.push(clone(duplicate.predictions[0]!));
    expect(validatePredictions(key, duplicate).map((i) => i.code)).toContain("duplicate_prediction");
    expectIssue(() => scoreBlindPack({ pack, key, predictions: duplicate }), "duplicate_prediction");

    const missing = clone(perfect);
    missing.predictions.pop();
    expect(validatePredictions(key, missing).map((i) => i.code)).toContain("missing_prediction");

    const unknownThread = clone(perfect);
    unknownThread.predictions.push({ ...clone(unknownThread.predictions[0]!), threadId: "t_unknown" });
    expect(validatePredictions(key, unknownThread).map((i) => i.code)).toContain("unknown_thread");

    const wrongCandidate = clone(perfect);
    const someThread = Object.entries(key.threads).find(([, t]) => t.originalId === "SRC_H1")!;
    const otherCandidates = Object.entries(key.threads).find(
      ([, t]) => t.originalId === "SRC_H2",
    )![1].candidates;
    const otherCid = Object.keys(otherCandidates)[0]!;
    const rec = wrongCandidate.predictions.find((p) => p.threadId === someThread[0])!;
    rec.bestReplyId = otherCid;
    expect(validatePredictions(key, wrongCandidate).map((i) => i.code)).toContain(
      "invalid_candidate",
    );

    const malformed = { packId: key.packId, predictions: [{ threadId: 123 }] };
    expect(validatePredictions(key, malformed).map((i) => i.code)).toContain(
      "malformed_prediction",
    );

    const mismatch = clone(perfect);
    mismatch.packId = "p_wrong";
    expect(validatePredictions(key, mismatch).map((i) => i.code)).toContain("pack_id_mismatch");
    expectIssue(() => scoreBlindPack({ pack, key, predictions: mismatch }), "pack_id_mismatch");
  });

  it("includes position, longest-answer and skip-HN-only baselines", () => {
    const report = scoreBlindPack({ pack, key, predictions: perfectPredictions(key) });
    const strategies: PredictionStrategy[] = ["position", "longest-answer", "skip-hn-only"];
    for (const strategy of strategies) {
      expect(report.baselines[strategy]).toBeDefined();
      expect(report.baselines[strategy].gateDecisionAccuracy.denominator).toBe(5);
    }
    // Skipping HN only gets every HN skip but misses the single non-HN skip.
    expect(report.baselines["skip-hn-only"].hnPolicy).toEqual({
      numerator: 1,
      denominator: 1,
      value: 1,
    });
    expect(report.baselines["skip-hn-only"].nonHnSkipRecall).toEqual({
      numerator: 0,
      denominator: 1,
      value: 0,
    });
    expect(report.baselines["skip-hn-only"].gateDecisionAccuracy).toEqual({
      numerator: 4,
      denominator: 5,
      value: 0.8,
    });
    // Position and longest-answer baselines are generated from the public pack alone.
    const position = baselinePredictions(pack, "position");
    expect(position.packId).toBe(pack.packId);
    expect(position.predictions).toHaveLength(5);
    expect(scoreBlindPack({ pack, key, predictions: position }).baselines.position).toEqual(
      report.baselines.position,
    );
  });
});

describe("blind benchmark CLI and path guards", () => {
  it("keeps source, pack and key files outside the repository", () => {
    const root = tempDir();
    const external = tempDir();
    expect(() => assertOutsideRepository(root, join(external, "corpus.json"), "corpus")).not.toThrow();
    expect(() => assertOutsideRepository(root, join(external, "nested", "corpus.json"), "corpus")).not.toThrow();
    expect(() => assertOutsideRepository(root, join(root, "..", "escape.json"), "corpus")).not.toThrow();
    expect(() => assertOutsideRepository(root, join(root, "corpus.json"), "corpus")).toThrow();
    const repo = join(root, "repo");
    expect(() => assertOutsideRepository(repo, join(repo, "raw", "corpus.json"), "corpus")).toThrow();
  });

  it("runs audit, pack and score locally against synthetic temp files", { timeout: 30_000 }, () => {
    const dir = tempDir();
    const corpusPath = join(dir, "corpus.json");
    const provPath = join(dir, "provenance.json");
    const packPath = join(dir, "pack.json");
    const keyPath = join(dir, "key.json");
    const predPath = join(dir, "predictions.json");
    writeFileSync(corpusPath, JSON.stringify(corpusFixture));
    writeFileSync(provPath, JSON.stringify(provenanceFixture));

    const script = join(repoRoot, "scripts", "eval", "blind-benchmark.ts");
    const run = (args: string[]) =>
      execFileSync(process.execPath, ["--import", "tsx", script, ...args], {
        cwd: repoRoot,
        encoding: "utf8",
        timeout: 10_000,
        env: { ...process.env, NO_COLOR: "1" },
      });

    const auditOut = run(["audit", "--corpus", corpusPath, "--provenance", provPath]);
    expect(JSON.parse(auditOut)).toMatchObject({ totalThreads: 9 });
    expect(auditOut).not.toContain("SRC_H1");
    expect(auditOut).not.toContain("PRIVATE_NOTE_SENTINEL");

    const packOut = run([
      "pack",
      "--corpus",
      corpusPath,
      "--provenance",
      provPath,
      "--split",
      "holdout",
      "--seed",
      "42",
      "--out",
      packPath,
      "--key-out",
      keyPath,
    ]);
    expect(JSON.parse(packOut)).toMatchObject({ packThreads: 5 });
    expect(existsSync(packPath)).toBe(true);
    expect(existsSync(keyPath)).toBe(true);
    const pack = JSON.parse(readFileSync(packPath, "utf8"));
    const key = JSON.parse(readFileSync(keyPath, "utf8")) as BlindPackKey;
    expect(JSON.stringify(pack)).not.toContain("SRC_H1");
    expect(JSON.stringify(key)).toContain("SRC_H1");
    writeFileSync(predPath, JSON.stringify(perfectPredictions(key)));

    const scoreOut = run(["score", "--pack", packPath, "--key", keyPath, "--predictions", predPath]);
    const score = JSON.parse(scoreOut);
    expect(score.metrics.gateDecisionAccuracy).toEqual({ numerator: 5, denominator: 5, value: 1 });
    expect(scoreOut).not.toContain("SRC_H1");
    expect(scoreOut).not.toContain("PRIVATE_NOTE_SENTINEL");
    expect(scoreOut).not.toContain("SYNTHETIC H1 C1");

    // A key path inside the repository must be refused by the CLI.
    const inside = join(repoRoot, "test", "fixtures", "eval", "should-not-exist-key.json");
    let failed = false;
    try {
      run([
        "pack",
        "--corpus",
        corpusPath,
        "--provenance",
        provPath,
        "--out",
        packPath,
        "--key-out",
        inside,
      ]);
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    expect(existsSync(inside)).toBe(false);
  });
});
