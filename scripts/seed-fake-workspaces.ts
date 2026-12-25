import { getDb, hasDatabaseUrl } from "@/lib/db/client";
import {
  exemplars,
  scanPicks,
  scanRuns,
  threadDecisions,
  threads,
  user,
  workspaceContext,
  workspaceMembers,
  workspaces,
} from "@/lib/db/schema";
import { buildFakeWorkspacePlans } from "@/lib/workspaces/fake-seed";

/**
 * Idempotent seed for ten fake founder workspaces (issue: fake workspaces).
 * Run with DATABASE_URL pointed at a development/staging branch:
 *   pnpm exec tsx scripts/seed-fake-workspaces.ts
 * Pass --dry-run to print the counts without touching the database.
 */
async function main(): Promise<void> {
  const plans = buildFakeWorkspacePlans();
  if (process.argv.includes("--dry-run")) {
    console.info(
      JSON.stringify({
        dryRun: true,
        workspaces: plans.length,
        threads: plans.reduce((n, plan) => n + plan.threads.length, 0),
        picks: plans.reduce((n, plan) => n + plan.picks.length, 0),
        exemplars: plans.reduce((n, plan) => n + plan.exemplars.length, 0),
        slugs: plans.map((plan) => plan.workspace.slug),
      }),
    );
    return;
  }
  if (!hasDatabaseUrl()) {
    throw new Error("DATABASE_URL or TEST_DATABASE_URL is required to seed fake workspaces");
  }
  const db = getDb();
  for (const plan of plans) {
    await db
      .insert(user)
      .values(plan.user)
      .onConflictDoUpdate({
        target: user.id,
        set: { name: plan.user.name, email: plan.user.email, emailVerified: true },
      });
    await db
      .insert(workspaces)
      .values(plan.workspace)
      .onConflictDoUpdate({
        target: workspaces.slug,
        set: { name: plan.workspace.name, plan: plan.workspace.plan },
      });
    await db
      .insert(workspaceMembers)
      .values(plan.member)
      .onConflictDoUpdate({
        target: workspaceMembers.userId,
        set: { workspaceId: plan.member.workspaceId, role: "owner" },
      });
    await db
      .insert(workspaceContext)
      .values(plan.context)
      .onConflictDoUpdate({
        target: workspaceContext.workspaceId,
        set: {
          product: plan.context.product,
          audience: plan.context.audience,
          competitors: plan.context.competitors,
          topics: plan.context.topics,
          website: plan.context.website,
          communities: plan.context.communities,
          market: plan.context.market,
          updatedAt: plan.context.updatedAt,
        },
      });
    await db.insert(scanRuns).values(plan.run).onConflictDoNothing();
    await db.insert(threads).values(plan.threads).onConflictDoNothing();
    await db.insert(scanPicks).values(plan.picks).onConflictDoNothing();
    await db.insert(threadDecisions).values(plan.decisions).onConflictDoNothing();
    await db.insert(exemplars).values(plan.exemplars).onConflictDoNothing();
  }
  console.info(JSON.stringify({ ok: true, seeded: plans.length }));
}

main().catch((error) => {
  console.error(
    "[seed-fake-workspaces] failed",
    error instanceof Error ? error.message : "UnknownError",
  );
  process.exitCode = 1;
});
