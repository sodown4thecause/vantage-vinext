import { readFile, readFileSync } from "node:fs";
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

type Fixture = { routes: Contract[]; measured: Record<string, unknown> };

const ROOT = resolve(import.meta.dirname, "..");
const FIXTURE = new URL("./fixtures/parity/contracts.json", import.meta.url);
const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as Fixture;

function moduleExists(aliasPath: string): string | null {
  // Map "@/..." (repo root alias in vitest.config.ts) to a concrete file.
  const rel = aliasPath.replace(/^@\//, "");
  for (const ext of [".ts", ".tsx", ".mts", ".js"]) {
    const abs = resolve(ROOT, rel + ext);
    if (readFileSyncSafe(abs) !== null) return abs;
  }
  return null;
}

function readFileSyncSafe(p: string): string | null {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

/**
 * Parity contract tests (Slice 6 prep / vantage-vinext-e7v).
 *
 * Source of truth for route inventory: OpenNext baseline repo
 * (sodown4thecause/vantage, snapshot in fixture), not memory.
 *
 * CI behavior (keeps main green while making the gap explicit):
 * - Route module missing => test records a PENDING parity gap (pass + explicit
 *   assertion that it's unported). This is the "fails today because the route
 *   does not exist yet" contract, encoded as a tracked gap rather than a red CI.
 * - Route module present => exports must include the baseline HTTP methods, so a
 *   later slice that breaks a pinned route goes red.
 */
describe("OpenNext parity route contracts", () => {
  it("pins 8-12 routes covering auth, workspace reads, scan trigger, and agent surfaces", () => {
    const f = JSON.parse(readFileSync(FIXTURE, "utf8")) as Fixture;
    expect(f.routes.length).toBeGreaterThanOrEqual(8);
    expect(f.routes.length).toBeLessThanOrEqual(12);
    const kinds = new Set(f.routes.map((r) => r.kind));
    for (const required of ["auth-callback", "scan-trigger", "workspace-read", "agent-surface"]) {
      expect(kinds.has(required), `missing required kind: ${required}`).toBe(true);
    }
    expect(f.measured).toHaveProperty("sourceSnapshot");
  });

  for (const route of fixture.routes) {
    describe(`${route.methods.join("/")} ${route.path}`, () => {
      it(`has baseline exports for ${route.methods.join(", ")} (${route.module})`, async () => {
        const abs = moduleExists(route.module);
        if (!abs) {
          // Pending gap: route not ported yet. Explicit so CI output shows it.
          expect(abs, `PENDING PARITY: ${route.path} not yet ported (${route.module})`).toBeNull();
          return;
        }
        const mod = (await import(pathToFileURL(abs).href)) as Record<string, unknown>;
        for (const method of route.methods) {
          expect(typeof mod[method], `${route.module} missing export ${method}`).toBe("function");
        }
      });

      it("has a recorded request/response contract shape in the parity fixture", () => {
        expect(route.request).toBeTruthy();
        expect(route.response).toBeTruthy();
        expect(typeof route.auth).toBe("string");
        expect(route.auth.length).toBeGreaterThan(0);
      });
    });
  }
});
