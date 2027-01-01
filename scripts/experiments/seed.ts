import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import { EXPERIMENT_SEEDS, experimentSeedSchema } from "../../lib/experiments/registry";

type Deps = {
  env?: Record<string, string | undefined>;
  sql?: NeonQueryFunction<false, false>;
  readFile?: (path: string) => Promise<string>;
  log?: (line: string) => void;
};

function connect(env: Record<string, string | undefined>, deps: Deps) {
  const workspace = env.CLIENT_ZERO_WORKSPACE_ID;
  if (!workspace || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspace) || (!deps.sql && !env.DATABASE_URL)) {
    throw new Error("Set CLIENT_ZERO_WORKSPACE_ID and DATABASE_URL");
  }
  return { workspace, sql: deps.sql ?? neon(env.DATABASE_URL!) };
}

/**
 * Inserts missing experiments only; an existing row keeps its status and text.
 * `--file <json>` adds that array of experiments as proposed instead of the seeds.
 * `--citation-baseline <share>` only sets what ai-citation-share is compared with.
 */
export async function runSeed(argv: string[], deps: Deps = {}): Promise<void> {
  const env = deps.env ?? process.env;
  const log = deps.log ?? console.log;
  const baselineFlag = argv.indexOf("--citation-baseline");
  if (baselineFlag >= 0) {
    const raw = argv[baselineFlag + 1];
    const share = Number(raw);
    if (!raw || !(share >= 0 && share <= 1)) throw new Error("--citation-baseline needs a share from 0 to 1");
    if (argv.includes("--dry-run")) return log(`dry run: citation baseline would be ${share}`);
    const { sql, workspace } = connect(env, deps);
    const rows = await sql`
      update experiments
         set config = jsonb_set(config, '{baselineShare}', to_jsonb(${share}::numeric)), updated_at = now()
       where workspace_id = ${workspace}::uuid and slug = 'ai-citation-share'
      returning slug
    `;
    if (!rows.length) throw new Error("ai-citation-share not found; seed first");
    return log(`citation baseline set to ${share}`);
  }
  const flag = argv.indexOf("--file");
  let entries = EXPERIMENT_SEEDS;
  let status = "active";
  if (flag >= 0) {
    const path = argv[flag + 1];
    if (!path) throw new Error("--file needs a path");
    const text = await (deps.readFile ?? ((file: string) => readFile(file, "utf8")))(path);
    entries = experimentSeedSchema.array().max(100).parse(JSON.parse(text));
    status = "proposed";
  }
  const count = (source: string) => entries.filter((entry) => entry.source === source).length;
  const summary = `${entries.length} experiments (${count("neon")} neon, ${count("aside")} aside) as ${status}`;
  if (argv.includes("--dry-run")) return log(`dry run: ${summary}`);

  const { sql, workspace } = connect(env, deps);
  let inserted = 0;
  const present: string[] = [];
  for (const entry of entries) {
    const rows = await sql`
      insert into experiments
        (workspace_id, slug, source, kind, segment, hypothesis, metric, decision_rule, config, status, priority)
      values (${workspace}::uuid, ${entry.slug}, ${entry.source}, ${entry.kind}, ${entry.segment ?? null},
              ${entry.hypothesis}, ${entry.metric}, ${JSON.stringify(entry.decisionRule)}::jsonb,
              ${JSON.stringify(entry.config)}::jsonb, ${status}, ${entry.priority ?? 100})
      on conflict (workspace_id, slug) do nothing
      returning slug
    `;
    inserted += rows.length;
    if (!rows.length) present.push(entry.slug);
  }
  log(`${summary}: inserted ${inserted}, already present ${present.length}`);
  // A proposal that reuses a slug was not loaded, so say which.
  if (flag >= 0 && present.length) throw new Error(`slugs already used, not loaded: ${present.join(", ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSeed(process.argv.slice(2)).catch((error: unknown) => {
    if (error instanceof Error && error.message.startsWith("slugs already used")) console.error(error.message);
    // Driver errors can echo connection details.
    console.error("experiments:seed failed; check the arguments, file and database configuration");
    process.exitCode = 1;
  });
}
