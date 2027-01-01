import { TREG_BASE_URL } from "./client";

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const isMicro = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * Compares treg's own charges per customer with ours. Counts and amounts only.
 * Unattributed spend is reported, not failed: it is also what the team spends by
 * hand on the same treg account.
 */
export async function reconcileTreg({ token, orgId, days, ledger, fetcher = fetch }: {
  token: string; orgId: string; days: number;
  /** What we recorded treg charging, by customer tag, over at least the same days. */
  ledger: ReadonlyMap<string, number>;
  fetcher?: typeof fetch;
}): Promise<{ ok: boolean; customers: number; missingCustomers: number; missingMicro: number; unattributedMicro: number }> {
  if (!/^[\w-]+$/.test(orgId)) throw new Error("TREG_ORG_ID is not a treg team id");
  const response = await fetcher(`${TREG_BASE_URL}/orgs/${orgId}/usage/by-tag?key=customer&days=${days}`, {
    headers: { "X-Treg-Token": token }, redirect: "manual", signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`treg usage report failed (${response.status})`);
  const report = record(await response.json());
  const { rows, attributed_micro: attributed, unattributed_micro: unattributed, total_micro: total } = report;
  if (!Array.isArray(rows) || !isMicro(attributed) || !isMicro(unattributed) || !isMicro(total)) throw new Error("Invalid treg usage report");
  let missingCustomers = 0;
  let missingMicro = 0;
  let listed = 0;
  for (const row of rows.map(record)) {
    if (typeof row.value !== "string" || !isMicro(row.charged_micro)) throw new Error("Invalid treg usage report");
    listed += row.charged_micro;
    const gap = row.charged_micro - (ledger.get(row.value) ?? 0);
    if (gap > 0) {
      missingCustomers += 1;
      missingMicro += gap;
    }
  }
  return {
    ok: listed === attributed && attributed + unattributed === total && missingMicro === 0,
    customers: rows.length, missingCustomers, missingMicro, unattributedMicro: unattributed,
  };
}
