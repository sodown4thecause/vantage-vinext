#!/usr/bin/env tsx
/**
 * Small offline CLI for the #144 developer benchmark manifest.
 *
 * Usage:
 *   tsx scripts/eval/benchmark-manifest.ts validate <manifest.json>
 *   tsx scripts/eval/benchmark-manifest.ts coverage <manifest-or-cases.json>
 *   tsx scripts/eval/benchmark-manifest.ts freeze <cases.json>
 *
 * No network, no database, no collection: reads a local JSON file only.
 */
import { readFileSync } from "node:fs";
import { validateBenchmarkManifest } from "../../lib/eval/benchmark-manifest.ts";
import { buildCoverageReport } from "../../lib/eval/benchmark-coverage.ts";
import { freezeNewest, UNSEEN_TARGET } from "../../lib/eval/benchmark-split.ts";

function usage(): never {
  console.error(
    "usage: benchmark-manifest.ts <validate|coverage|freeze> <file.json>",
  );
  process.exit(2);
}

function readJson(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    console.error(`error: file not found: ${file}`);
    process.exit(1);
  }
  try {
    return JSON.parse(text);
  } catch {
    console.error(`error: invalid JSON: ${file}`);
    process.exit(1);
  }
}

const [command, file] = process.argv.slice(2);
if (!command || !file) usage();

const data = readJson(file);

if (command === "validate") {
  const result = validateBenchmarkManifest(data);
  console.log(JSON.stringify({ valid: result.valid, issues: result.issues }, null, 2));
  process.exit(result.valid ? 0 : 1);
}

if (command === "coverage") {
  const input = (data ?? {}) as Record<string, unknown>;
  const report = buildCoverageReport({
    cases: Array.isArray(input.cases) ? (input.cases as never[]) : [],
    oldCases: Array.isArray(input.oldCases) ? (input.oldCases as never[]) : [],
    exclusions: Array.isArray(input.exclusions) ? (input.exclusions as never[]) : [],
    deletions: Array.isArray(input.deletions) ? (input.deletions as never[]) : [],
  });
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

if (command === "freeze") {
  const input = (data ?? {}) as Record<string, unknown>;
  const cases = Array.isArray(input.cases) ? input.cases : [];
  const target =
    typeof input.target === "number" && Number.isInteger(input.target)
      ? input.target
      : UNSEEN_TARGET;
  console.log(JSON.stringify(freezeNewest(cases as never[], target), null, 2));
  process.exit(0);
}

usage();
