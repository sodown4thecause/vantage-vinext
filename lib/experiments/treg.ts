/** Minimal treg gateway client. Every request carries a hard cost cap. */

export type TregRequest = {
  endpoint: string;
  body: Record<string, unknown>;
  maxCostUsd: number;
  idempotencyKey: string;
  /** Free daily route unless true. Callers budget the paid provider before setting it. */
  paid?: boolean;
};
export type TregCall = (request: TregRequest) => Promise<{ data: unknown; costUsd: number }>;

export function createTregClient(options: {
  token: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}): TregCall {
  const fetcher = options.fetcher ?? fetch;
  const wait = options.timeoutMs;
  const timeoutMs = wait && wait > 0 && wait <= 600_000 ? wait : 30_000;
  return async ({ endpoint, body, maxCostUsd, idempotencyKey, paid }) => {
    if (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0) throw new Error("treg call needs a positive cost cap");
    const response = await fetcher(`https://treg.to/call/${endpoint}${paid ? "" : ":free"}`, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "X-Treg-Token": options.token,
        "X-Treg-Route-Max-Cost": String(maxCostUsd),
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Status only: a provider body can echo credentials or personal data.
    if (!response.ok) throw new Error(`treg call failed (${response.status})`);
    const micro = Number(response.headers.get("X-Treg-Cost-Micro") ?? 0);
    return {
      data: await response.json(),
      costUsd: Number.isFinite(micro) && micro > 0 ? micro / 1_000_000 : 0,
    };
  };
}
