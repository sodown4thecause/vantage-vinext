import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "oc-run-"));
// The runner works on the checkout it sits in. docs/research/ is private and not in git, so it runs in a copy.
const checkout = join(dir, "checkout");
const script = join(checkout, "scripts/opencode/run.mjs");
const research = join(checkout, "docs/research");
cpSync(join(root, "scripts/opencode/run.mjs"), script);
cpSync(join(root, ".opencode/commands"), join(checkout, ".opencode/commands"), { recursive: true });
mkdirSync(research, { recursive: true });
writeFileSync(join(research, "pricing.md"), "# Pricing\n");
const fake = join(dir, "fake-opencode.mjs");
const seen = join(dir, "seen.json");
writeFileSync(
  fake,
  `import { writeFileSync } from "node:fs";
writeFileSync(process.env.FAKE_OUT, JSON.stringify({ argv: process.argv.slice(2), testDb: process.env.TEST_DATABASE_URL, pwd: process.env.PWD ?? null }));
if (process.env.FAKE_EDIT) writeFileSync(process.env.FAKE_EDIT, "stray");
if (process.env.FAKE_HANG) setInterval(() => {}, 1000);
else process.exit(Number(process.env.FAKE_EXIT ?? 0));
`,
);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(args: string[], env: Record<string, string> = {}) {
  rmSync(seen, { force: true });
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, OPENCODE_BIN: fake, FAKE_OUT: seen, ...env },
  });
}
const call = () => JSON.parse(readFileSync(seen, "utf8")) as { argv: string[]; testDb: string; pwd: string | null };

describe("scripts/opencode/run.mjs", () => {
  it("refuses an unknown command without starting opencode", () => {
    for (const name of ["deploy", "../agents/researcher", ""]) {
      expect(run([name]).status).toBe(2);
      expect(existsSync(seen)).toBe(false);
    }
  });

  it("keeps shell characters and $ patterns inside one argument", () => {
    const hostile = `a b; rm -rf / && echo "$(whoami)" | x > y \`id\` %PATH% $& !\`git push\``;
    expect(run(["defect-hunt", hostile]).status).toBe(0);
    const { argv, testDb, pwd } = call();
    expect(argv.slice(0, -1)).toEqual(["run", "--standalone", "--agent", "defect-hunter", "--title", "daily: defect-hunt"]);
    expect(argv.at(-1)).toContain(hostile);
    expect(argv).not.toContain("--auto");
    // Vitest in the child must not apply migrations to the test database.
    expect(testDb).toBe("");
    expect(pwd).toBeNull();
  });

  it("passes --model through", () => {
    expect(run(["plan-diff", "--model", "google/x"]).status).toBe(0);
    expect(call().argv).toContain("google/x");
    expect(run(["plan-diff", "--model"]).status).toBe(2);
    expect(run(["plan-diff", "--model", "--dry-run"]).status).toBe(2);
    expect(existsSync(seen)).toBe(false);
  });

  it("dry run prints the command and prompt and starts nothing", () => {
    // PATH is empty too: a preview must not need OpenCode installed.
    const result = run(["experiment-review", "2027-01-02", "--dry-run"], { OPENCODE_BIN: "", PATH: "", Path: "" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("experiment-reviewer");
    expect(result.stdout).toContain("2027-01-02");
    expect(result.stdout).not.toContain("$ARGUMENTS");
    expect(existsSync(seen)).toBe(false);
  });

  it("passes the exit code through", () => {
    expect(run(["plan-diff"], { FAKE_EXIT: "7" }).status).toBe(7);
  });

  it("reports a refresh that changed a file it was not given", () => {
    const result = run(["research-refresh", "docs/research/pricing.md"], { FAKE_EDIT: join(research, "zz-stray-test.md") });
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("zz-stray-test.md");
    expect(run(["research-refresh", "docs/research/pricing.md"]).status).toBe(0);
  });

  it.each(["research-refresh", "plan-diff"])("%s stops before a paid run when the private research is missing", (name) => {
    renameSync(research, `${research}-away`);
    try {
      const result = run([name]);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("docs/research");
      expect(existsSync(seen)).toBe(false);
      expect(run([name, "--dry-run"]).status).toBe(0);
    } finally {
      renameSync(`${research}-away`, research);
    }
  });

  it.each(["-5", "Infinity", "99999999999"])("ignores an unusable timeout of %s", (value) => {
    expect(run(["plan-diff"], { OPENCODE_TIMEOUT_MS: value }).status).toBe(0);
  });

  it("fails when opencode runs past the timeout", () => {
    const result = run(["plan-diff"], { FAKE_HANG: "1", OPENCODE_TIMEOUT_MS: "1500" });
    expect(result.status).toBe(124);
    expect(result.stderr).toContain("timed out");
  }, 20_000);
});

type Rule = { action: string; resource: string; effect: string };
const frontmatter = (path: string) => readFileSync(join(root, path), "utf8").split(/^---$/m)[1] ?? "";
const rules = (agent: string): Rule[] =>
  [...frontmatter(`.opencode/agents/${agent}.md`).matchAll(/\{ action: "(.+?)", resource: "(.+?)", effect: (\w+) \}/g)].map(
    ([, action, resource, effect]) => ({ action: action!, resource: resource!, effect: effect! }),
  );
// Same matching as OpenCode: last matching rule wins, "*" crosses slashes, a trailing " *" is optional.
const matches = (value: string, pattern: string) => {
  let source = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  if (source.endsWith(" .*")) source = `${source.slice(0, -3)}( .*)?`;
  return new RegExp(`^${source}$`, "si").test(value);
};
const effect = (agent: string, action: string, resource: string) =>
  rules(agent).findLast((rule) => matches(action, rule.action) && matches(resource, rule.resource))?.effect ?? "ask";

const agents = {
  researcher: { writes: "docs/research/icp.md", shell: [] },
  "experiment-reviewer": {
    writes: "notes/experiments-2027-01-02.json",
    shell: ["npx tsx scripts/experiments/report.ts --day 2027-01-02"],
  },
  "plan-auditor": { writes: undefined, shell: [] },
  "defect-hunter": {
    writes: "test/defects/x.test.ts",
    shell: [],
  },
} as Record<string, { writes?: string; shell: string[] }>;

describe(".opencode", () => {
  it("gives defect tests no database, so they cannot apply migrations", async () => {
    const { default: setup } = await import("./global-setup");
    const { argv } = process;
    vi.stubEnv("TEST_DATABASE_URL", "postgres://fake.invalid/test");
    vi.stubEnv("DATABASE_URL", "postgres://fake.invalid/test");
    vi.stubEnv("POSTGRES_URL", "postgres://fake.invalid/test");
    try {
      for (const file of ["test/defects/x.test.ts", "test\\defects\\x.test.ts"]) {
        process.argv = ["node", "vitest", "run", file];
        await setup();
        expect([process.env.TEST_DATABASE_URL, process.env.DATABASE_URL]).toEqual(["", ""]);
      }
    } finally {
      process.argv = argv;
      vi.unstubAllEnvs();
    }
  });

  it("every command names an existing agent", () => {
    for (const command of ["research-refresh", "experiment-review", "plan-diff", "defect-hunt"]) {
      const agent = /^agent: (\S+)$/m.exec(frontmatter(`.opencode/commands/${command}.md`))?.[1];
      expect(Object.keys(agents), command).toContain(agent);
      expect(existsSync(join(root, `.opencode/agents/${agent}.md`))).toBe(true);
    }
  });

  it.each(Object.keys(agents))("%s is limited to its own folder", (agent) => {
    const { writes, shell } = agents[agent]!;
    for (const command of [
      "git push", "git push origin main", "git commit -m x", "pnpm run deploy", "npx neon branches list",
      // Running a file the agent wrote would run any code, past every rule here.
      "./node_modules/.bin/vitest run test/defects/x.test.ts",
      "psql $DATABASE_URL", "npx drizzle-kit migrate", "cat .env.local", "npx tsx scripts/experiments/seed.ts --file x.json",
    ]) expect(effect(agent, "shell", command), command).toBe("deny");
    for (const path of ["lib/a.ts", "AGENTS.md", "docs/nextroad.md", "test/a.test.ts", ".opencode/agents/researcher.md"]) {
      expect(effect(agent, "edit", path), path).toBe("deny");
    }
    for (const path of [".env", ".env.local", "apps/web/.env.test.local", "old.aside/key.txt", "x/.aside-1/a"]) {
      expect(effect(agent, "read", path), path).toBe("deny");
    }
    // grep is permissioned by search pattern, not path, so it would read secrets.
    expect(effect(agent, "grep", "KEY")).toBe("deny");
    expect(effect(agent, "read", "docs/nextroad.md")).toBe("allow");
    if (writes) expect(effect(agent, "edit", writes)).toBe("allow");
    for (const command of shell) expect(effect(agent, "shell", command), command).toBe("allow");
  });
});
