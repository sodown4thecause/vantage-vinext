import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { extractRoutineResults, ROUTINE_COUNTS } from "@/lib/experiments/routine-results";
import { ROUTINE_SLUGS } from "@/lib/experiments/types";
it("every documented result block is accepted", () => {
  const found = extractRoutineResults(readFileSync("docs/aside-routines.md", "utf8"));
  expect(found.every((f) => f.ok)).toBe(true);
  expect(found.map((f) => f.ok && f.value.routine).sort()).toEqual([...ROUTINE_SLUGS].sort());
  for (const f of found) if (f.ok) expect(Object.keys(f.value.counts).sort()).toEqual([...ROUTINE_COUNTS[f.value.routine]].sort());
});
