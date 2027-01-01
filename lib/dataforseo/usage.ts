import { sql } from "drizzle-orm";

import { recordProviderUsage, toMicro } from "@/lib/billing/provider-usage";
import type { AdapterEnv } from "@/lib/env";
import { getDb } from "@/lib/db/client";
import { usageEvents } from "@/lib/db/schema";
import { hasTregToken } from "@/lib/treg/client";

import type { AiEngine, SeoCapabilityId } from "./types";

type UsageCapability = SeoCapabilityId | `ai_answer_${AiEngine}`;

export const DATAFORSEO_USAGE_KIND = "dataforseo.usage";
const DATAFORSEO_BUDGET_KIND = "dataforseo.budget";
const CAP_ENV = "VANTAGE_DATAFORSEO_DAILY_CAP_USD";
const CAP_ERROR = `${CAP_ENV} must be a positive number`;
const BUDGET_ERROR = "DataForSEO daily cap exceeded";
const FLOAT_EPSILON = 1e-9;

export type DataForSeoUsageEvent = {
  workspaceId: string;
  kind: typeof DATAFORSEO_USAGE_KIND;
  meta: {
    provider: "dataforseo";
    capability: UsageCapability;
    estimateUsd: number;
    costUsd: number;
  };
};

export type DataForSeoBudgetReservation = {
  /** usage_events row id for the per-workspace/day budget counter. */
  id: string;
  committedUsd: number;
};

export type DataForSeoUsageDeps = {
  env?: AdapterEnv;
  spentTodayUsd?: (workspaceId: string) => Promise<number> | number;
  now?: () => Date;
  record?: (event: DataForSeoUsageEvent) => Promise<void> | void;
};

export type RecordDataForSeoUsageInput = {
  capability: UsageCapability;
  estimateUsd: number;
  costUsd: number;
  /** The real cost is unknown: count it against the cap, but do not bill it. */
  estimated?: boolean;
  /** Reservation id returned by assertDataForSeoBudget, when reserving in Postgres. */
  reservationId?: string;
};

export function resolveDataForSeoDailyCapUsd(
  env: AdapterEnv = process.env,
): number {
  const raw = env[CAP_ENV];
  if (raw === undefined) throw new Error(CAP_ERROR);
  const trimmed = raw.trim();
  if (!trimmed) throw new Error(CAP_ERROR);
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) throw new Error(CAP_ERROR);
  return value;
}

function dayStartUtc(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}

/**
 * Atomically reserve `estimateUsd` against a per-workspace/day counter row.
 * The upsert serialises concurrent reservations on the row's primary key:
 * losers re-evaluate the WHERE against the committed row and return no row
 * when the cap would be exceeded.
 */
async function reserveBudgetInDb(
  workspaceId: string,
  estimateUsd: number,
  cap: number,
  now: Date,
): Promise<DataForSeoBudgetReservation> {
  const dayStart = dayStartUtc(now);
  const dayKey = dayStart.toISOString();
  const seed = `${workspaceId}:${dayKey}`;
  const result = (await getDb().execute(sql`
    INSERT INTO "usage_events" ("id", "workspace_id", "kind", "meta", "created_at")
    SELECT
      md5(${seed})::uuid,
      ${workspaceId}::uuid,
      ${DATAFORSEO_BUDGET_KIND},
      jsonb_build_object(
        'day', ${dayKey}::text,
        'committedUsd',
        COALESCE((
          SELECT SUM(("meta"->>'costUsd')::numeric)
          FROM "usage_events"
          WHERE "workspace_id" = ${workspaceId}::uuid
            AND "kind" = ${DATAFORSEO_USAGE_KIND}
            AND "created_at" >= ${dayStart}
        ), 0) + ${estimateUsd}::numeric
      ),
      ${dayStart}
    WHERE COALESCE((
      SELECT SUM(("meta"->>'costUsd')::numeric)
      FROM "usage_events"
      WHERE "workspace_id" = ${workspaceId}::uuid
        AND "kind" = ${DATAFORSEO_USAGE_KIND}
        AND "created_at" >= ${dayStart}
    ), 0) + ${estimateUsd}::numeric <= ${cap}::numeric
    ON CONFLICT ("id") DO UPDATE
    SET "meta" = jsonb_set(
      "usage_events"."meta",
      '{committedUsd}',
      to_jsonb(
        COALESCE(("usage_events"."meta"->>'committedUsd')::numeric, 0) + ${estimateUsd}::numeric
      )
    )
    WHERE COALESCE(("usage_events"."meta"->>'committedUsd')::numeric, 0) + ${estimateUsd}::numeric <= ${cap}::numeric
    RETURNING "id"::text AS "id",
      COALESCE(("meta"->>'committedUsd')::numeric, 0)::float8 AS "committedUsd"
  `)) as unknown as {
    rows?: Array<{ id?: unknown; committedUsd?: unknown }>;
  };

  const row = result?.rows?.[0];
  if (!row || typeof row.id !== "string") {
    throw new Error(BUDGET_ERROR);
  }
  const committedUsd = Number(row.committedUsd);
  if (!Number.isFinite(committedUsd) || committedUsd < 0) {
    throw new Error(BUDGET_ERROR);
  }
  return { id: row.id, committedUsd };
}

export async function assertDataForSeoBudget(
  workspaceId: string,
  estimateUsd: number,
  deps: DataForSeoUsageDeps = {},
): Promise<DataForSeoBudgetReservation | undefined> {
  const cap = resolveDataForSeoDailyCapUsd(deps.env);
  if (!Number.isFinite(estimateUsd) || estimateUsd < 0) {
    throw new Error("DataForSEO estimate must be a non-negative number");
  }

  // Injectable read-only path for tests/callers that supply their own spend.
  if (deps.spentTodayUsd) {
    const spent = await deps.spentTodayUsd(workspaceId);
    if (
      !Number.isFinite(spent) ||
      spent < 0 ||
      spent + estimateUsd > cap + FLOAT_EPSILON
    ) {
      throw new Error(BUDGET_ERROR);
    }
    return undefined;
  }

  if (estimateUsd > cap + FLOAT_EPSILON) {
    throw new Error(BUDGET_ERROR);
  }
  return reserveBudgetInDb(
    workspaceId,
    estimateUsd,
    cap,
    deps.now?.() ?? new Date(),
  );
}

export async function recordDataForSeoUsage(
  workspaceId: string,
  input: RecordDataForSeoUsageInput,
  deps: DataForSeoUsageDeps = {},
): Promise<void> {
  const event: DataForSeoUsageEvent = {
    workspaceId,
    kind: DATAFORSEO_USAGE_KIND,
    meta: {
      provider: "dataforseo",
      capability: input.capability,
      estimateUsd: input.estimateUsd,
      costUsd: input.costUsd,
    },
  };

  if (deps.record) {
    await deps.record(event);
    return;
  }

  if (input.reservationId) {
    const deltaUsd = input.costUsd - input.estimateUsd;
    await getDb().execute(sql`
      UPDATE "usage_events"
      SET "meta" = jsonb_set(
        "meta",
        '{committedUsd}',
        to_jsonb(
          GREATEST(
            0,
            COALESCE(("meta"->>'committedUsd')::numeric, 0) + ${deltaUsd}::numeric
          )
        )
      )
      WHERE "id" = ${input.reservationId}::uuid
        AND "workspace_id" = ${workspaceId}::uuid
        AND "kind" = ${DATAFORSEO_BUDGET_KIND}
    `);
  }

  const id = crypto.randomUUID();
  await getDb().insert(usageEvents).values({
    id,
    workspaceId,
    kind: event.kind,
    meta: event.meta,
  });
  // A call through treg is already in the usage ledger, under treg's id.
  if (input.estimated || hasTregToken(deps.env ?? process.env)) return;
  await recordProviderUsage({
    id: `event:${id}`, workspaceId, via: "direct", provider: "dataforseo", feature: input.capability,
    costMicro: toMicro(input.costUsd), chargedMicro: null,
  });
}
