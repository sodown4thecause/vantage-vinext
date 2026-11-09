import { and, eq, gt, sql } from "drizzle-orm";

import { agentTokenPepper } from "@/lib/agent/config";
import { hashSecret } from "@/lib/agent/crypto";
import { getDb } from "@/lib/db/client";
import { usageEvents } from "@/lib/db/schema";

/** First hop from Cloudflare or a proxy chain. Null means the caller is unknown. */
export function clientIp(req: Request): string | null {
  const direct = req.headers.get("cf-connecting-ip")?.trim();
  if (direct) return direct;
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || null;
}

/** Hashed client IP for rate limiting and audit. The raw address is never stored. */
export async function agentIpHash(req: Request): Promise<string | null> {
  const ip = clientIp(req);
  if (!ip) return null;
  return hashSecret(ip, agentTokenPepper());
}

/**
 * Fixed-window cap over `usage_events`, because request handling has no durable
 * in-memory counter. Records the attempt when it is allowed. A null key skips
 * the check rather than blocking an unidentifiable caller.
 */
export async function agentRateLimit(
  action: string,
  key: string | null,
  limit = 3,
  windowSeconds = 60,
): Promise<boolean> {
  if (!key) return true;
  const since = new Date(Date.now() - windowSeconds * 1_000);
  const [row] = await getDb()
    .select({ n: sql<number>`count(*)::int` })
    .from(usageEvents)
    .where(
      and(
        eq(usageEvents.kind, action),
        sql`${usageEvents.meta}->>'key' = ${key}`,
        gt(usageEvents.createdAt, since),
      ),
    );
  if ((row?.n ?? 0) >= limit) return false;
  await getDb().insert(usageEvents).values({ kind: action, meta: { key } });
  return true;
}
