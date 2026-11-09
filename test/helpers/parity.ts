import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export type ParityRoute = {
  id: string;
  methods: string[];
  path: string;
  module: string;
  kind: string;
  auth: string;
  request: Record<string, unknown>;
  response: Record<string, unknown>;
  baseline: string;
};

export type ParityFixture = {
  routes: ParityRoute[];
  /**
   * How many pinned routes are expected to remain unported. Lower it in the PR
   * that ports one; omit it once every pin is ported.
   */
  pendingCeiling?: number;
  measured: Record<string, unknown>;
};

export function loadContracts(): ParityFixture {
  return JSON.parse(
    readFileSync(resolve("test/fixtures/parity/contracts.json"), "utf8"),
  ) as ParityFixture;
}

/**
 * A pin counts as ported when its module exists. Shared by the contract test
 * (which counts pins) and the live smoke test (which probes them), so the two
 * can never disagree about what "ported" means.
 */
export function modulePath(aliasPath: string): string | null {
  const rel = aliasPath.replace(/^@\//, "");
  for (const ext of [".ts", ".tsx", ".mts", ".js"]) {
    const abs = resolve(rel + ext);
    if (existsSync(abs)) return abs;
  }
  return null;
}

export function portedRoutes(fixture: ParityFixture): ParityRoute[] {
  return fixture.routes.filter((route) => modulePath(route.module) !== null);
}
