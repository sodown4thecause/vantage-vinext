import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BENCHMARK_SPLITS,
  BlindBenchmarkValidationError,
  assertOutsideRepository,
  auditBlindBenchmark,
  buildBlindPack,
  scoreBlindPack,
  validateBlindBenchmark,
  type BenchmarkSplit,
  type BlindPackKey,
} from "../../lib/eval/blind-reply-benchmark";

const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));

interface ParsedArgs {
  command: string;
  flags: Map<string, string>;
  booleans: Set<string>;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const [command = "", ...rest] = argv;
  const flags = new Map<string, string>();
  const booleans = new Set<string>();
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index]!;
    if (!token.startsWith("--")) continue;
    const name = token.slice(2);
    const next = rest[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags.set(name, next);
      index += 1;
    } else {
      booleans.add(name);
    }
  }
  return { command, flags, booleans };
}

function requiredFlag(parsed: ParsedArgs, name: string): string {
  const value = parsed.flags.get(name);
  if (!value) throw new Error(`Missing required --${name} argument.`);
  return value;
}

function readJson(path: string, label: string): unknown {
  assertOutsideRepository(repoRoot, path, label);
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    throw new Error(`Unable to read ${label} JSON at ${path}.`);
  }
}

function writeExternal(path: string, label: string, value: unknown, mode?: number): void {
  assertOutsideRepository(repoRoot, path, label);
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { mode });
}

function main(): void {
  const parsed = parseArgs(process.argv.slice(2));
  const command = parsed.command;

  if (command === "audit") {
    const corpusPath = resolve(requiredFlag(parsed, "corpus"));
    const provenancePath = resolve(requiredFlag(parsed, "provenance"));
    const corpus = readJson(corpusPath, "corpus");
    const provenance = readJson(provenancePath, "provenance");
    const report = auditBlindBenchmark(corpus, provenance);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (command === "pack") {
    const corpusPath = resolve(requiredFlag(parsed, "corpus"));
    const provenancePath = resolve(requiredFlag(parsed, "provenance"));
    const outPath = resolve(requiredFlag(parsed, "out"));
    const keyOutPath = resolve(requiredFlag(parsed, "key-out"));
    const split = (parsed.flags.get("split") ?? "holdout") as BenchmarkSplit;
    if (!BENCHMARK_SPLITS.includes(split)) throw new Error("Invalid --split value.");
    const seedText = parsed.flags.get("seed") ?? "42";
    const seed = Number(seedText);
    if (!Number.isSafeInteger(seed)) throw new Error("Invalid --seed value.");
    assertOutsideRepository(repoRoot, outPath, "pack output");
    assertOutsideRepository(repoRoot, keyOutPath, "key output");
    const corpus = readJson(corpusPath, "corpus");
    const provenance = readJson(provenancePath, "provenance");
    const validated = validateBlindBenchmark(corpus, provenance);
    const { pack, key } = buildBlindPack(validated, { split, seed });
    writeExternal(outPath, "pack output", pack);
    writeExternal(keyOutPath, "key output", key, 0o600);
    console.log(
      JSON.stringify(
        {
          packId: pack.packId,
          split: pack.split,
          packThreads: pack.threads.length,
          candidates: pack.threads.reduce((count, thread) => count + thread.candidates.length, 0),
          out: outPath,
          keyOut: keyOutPath,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "score") {
    const packPath = resolve(requiredFlag(parsed, "pack"));
    const keyPath = resolve(requiredFlag(parsed, "key"));
    const predictionsPath = resolve(requiredFlag(parsed, "predictions"));
    const pack = readJson(packPath, "pack") as Parameters<typeof scoreBlindPack>[0]["pack"];
    const key = readJson(keyPath, "key") as BlindPackKey;
    const predictions = readJson(predictionsPath, "predictions");
    const report = scoreBlindPack({ pack, key, predictions });
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.error(
    "Usage: tsx scripts/eval/blind-benchmark.ts <audit|pack|score> [options]\n" +
      "  audit --corpus <path> --provenance <path>\n" +
      "  pack  --corpus <path> --provenance <path> --out <pack.json> --key-out <key.json> [--split holdout] [--seed 42]\n" +
      "  score --pack <pack.json> --key <key.json> --predictions <predictions.json>",
  );
  process.exitCode = 2;
}

try {
  main();
} catch (error) {
  if (error instanceof BlindBenchmarkValidationError) {
    console.error(
      JSON.stringify(
        { error: "validation_failed", issues: error.issues.map((issue) => ({ code: issue.code, path: issue.path })) },
        null,
        2,
      ),
    );
  } else {
    console.error(error instanceof Error ? error.message : "blind benchmark command failed");
  }
  process.exitCode = 1;
}
