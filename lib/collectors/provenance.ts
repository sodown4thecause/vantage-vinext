import type { AdapterEnv } from "@/lib/env";

/**
 * Fixture provenance policy, ported from the OpenNext repo. Every collector
 * records which provider produced its conversations (`provenance.provider`,
 * `provenance.mocked`). Production rejects samples unless ALLOW_FIXTURES=true
 * explicitly opts in; persisted samples keep their mocked metadata so they
 * never pass themselves off as live leads.
 */

const FIXTURE_PROVIDER = "fixture";

/** True when a provider result is bundled sample data, not live platform data. */
export function isFixtureProvider(provider: string): boolean {
  return provider === FIXTURE_PROVIDER;
}

function isProduction(env: AdapterEnv): boolean {
  return env.NODE_ENV === "production";
}

export function fixturesAllowed(env: AdapterEnv = process.env): boolean {
  if (!isProduction(env)) {
    return true;
  }
  return env.ALLOW_FIXTURES === "true";
}

/** Fail the collector when it would persist fixture data without an explicit opt-in. */
export function assertRealProvider(
  meta: { provider: string },
  collector: string,
  env: AdapterEnv = process.env,
): void {
  if (!isFixtureProvider(meta.provider) || fixturesAllowed(env)) {
    return;
  }
  throw new Error(
    `${collector}: fixture fallback is disabled in production; set ALLOW_FIXTURES=true to override`,
  );
}
