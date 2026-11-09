import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

type Contract = {
  id: string;
  methods: string[];
  path: string;
  module: string;
  auth: string;
  kind: string;
  request: unknown;
  response: unknown;
  baseline: string;
};

type Fixture = {
  /**
   * How many pinned routes are expected to remain unported. Lower it in the PR
   * that ports one; omit it once every pin is ported.
   */
  pendingCeiling?: number;
  routes: Contract[];
  measured: Record<string, unknown>;
};

const ROOT = resolve(import.meta.dirname, "..");
const FIXTURE = new URL("./fixtures/parity/contracts.json", import.meta.url);
const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as Fixture;

function readFileSyncSafe(p: string): string | null {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

/** Map "@/..." (repo root alias in vitest.config.ts) to a concrete file, or null. */
function modulePath(aliasPath: string): string | null {
  const rel = aliasPath.replace(/^@\//, "");
  for (const ext of [".ts", ".tsx", ".mts", ".js"]) {
    const abs = resolve(ROOT, rel + ext);
    if (readFileSyncSafe(abs) !== null) return abs;
  }
  return null;
}

const ported: Contract[] = [];
const pending: Contract[] = [];
for (const route of fixture.routes) {
  (modulePath(route.module) ? ported : pending).push(route);
}
const pendingList = pending.map((r) => `${r.methods.join("/")} ${r.path}`);

/**
 * Parity contract tests (Slice 6 / #28, gap visibility follow-up).
 *
 * Source of truth for route inventory: OpenNext baseline
 * (sodown4thecause/vantage@71c667a), recorded in the fixture — not memory.
 *
 * The pending count is pinned by `pendingCeiling` and asserted for equality, so
 * the number can only fall: porting a route turns the suite red until the
 * ceiling is lowered in the same PR, and each unported route is named in the
 * failing message and in its own test.
 */
describe("OpenNext parity route contracts", () => {
  it("pins 8-12 routes covering auth, workspace reads, scan trigger, and agent surfaces", () => {
    expect(fixture.routes.length).toBeGreaterThanOrEqual(8);
    expect(fixture.routes.length).toBeLessThanOrEqual(12);
    const kinds = new Set(fixture.routes.map((r) => r.kind));
    for (const required of ["auth-callback", "scan-trigger", "workspace-read", "agent-surface"]) {
      expect(kinds.has(required), `missing required kind: ${required}`).toBe(true);
    }
    expect(fixture.measured).toHaveProperty("sourceSnapshot");
  });

  it(`keeps the pending parity count falling — ${pending.length} of ${fixture.routes.length} unported`, () => {
    if (fixture.pendingCeiling === undefined) {
      expect(pending.length, "No ceiling set, so every pinned route must be ported.").toBe(0);
      return;
    }
    const hint = pending.length
      ? `Port a pin, then lower "pendingCeiling" in test/fixtures/parity/contracts.json to ${pending.length}. Pending: ${pendingList.join("; ")}`
      : 'Every pinned route is ported. Remove "pendingCeiling" from test/fixtures/parity/contracts.json.';
    expect(pending.length, hint).toBe(fixture.pendingCeiling);
  });

  it("keeps the ceiling inside the pinned inventory", () => {
    if (fixture.pendingCeiling === undefined) {
      expect(pending.length).toBe(0);
      return;
    }
    expect(fixture.pendingCeiling).toBeGreaterThanOrEqual(0);
    expect(fixture.pendingCeiling).toBeLessThanOrEqual(fixture.routes.length);
  });

  for (const route of ported) {
    describe(`ported: ${route.methods.join("/")} ${route.path}`, () => {
      it(`exports ${route.methods.join(", ")} from ${route.module}`, async () => {
        const abs = modulePath(route.module);
        expect(abs, `${route.path} vanished after being counted as ported`).not.toBeNull();
        const mod = (await import(pathToFileURL(abs! as string).href)) as Record<string, unknown>;
        for (const method of route.methods) {
          expect(typeof mod[method], `${route.module} missing export ${method}`).toBe("function");
        }
      });

      it("has a recorded request/response contract shape", () => {
        expect(route.request).toBeTruthy();
        expect(route.response).toBeTruthy();
        expect(route.auth.length).toBeGreaterThan(0);
      });
    });
  }

  for (const route of pending) {
    it(`pending parity: ${route.methods.join("/")} ${route.path} is not ported yet`, () => {
      expect(
        modulePath(route.module),
        `${route.path} now exists — move it out of pending and lower "pendingCeiling" to ${Math.max(0, (fixture.pendingCeiling ?? 1) - 1)}`,
      ).toBeNull();
    });
  }
});
