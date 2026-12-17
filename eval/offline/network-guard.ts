/**
 * Offline eval guard: any attempted outbound model/provider/network call
 * throws instead of silently reaching the network. Provider calls are
 * serialized so replacing globalThis.fetch for one call cannot race another.
 */
export class OfflineNetworkError extends Error {
  constructor(target: string) {
    super(`offline eval blocked outbound network call to ${target}`);
    this.name = "OfflineNetworkError";
  }
}

export type OfflineGuardState = { blocked: number };

export async function withOfflineGuard<T>(
  fn: (state: OfflineGuardState) => Promise<T>,
): Promise<{ result: T; blocked: number }> {
  const originalFetch = globalThis.fetch;
  const state: OfflineGuardState = { blocked: 0 };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    state.blocked += 1;
    const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    throw new OfflineNetworkError(target);
  }) as typeof fetch;
  try {
    const result = await fn(state);
    return { result, blocked: state.blocked };
  } finally {
    globalThis.fetch = originalFetch;
  }
}
