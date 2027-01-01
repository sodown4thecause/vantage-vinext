#!/usr/bin/env node
/**
 * Headless runner for the four daily OpenCode commands:
 *   node scripts/opencode/run.mjs <command> [args...] [--dry-run] [--model provider/model]
 *
 * `opencode run "/name"` (v2.2.7) sends the slash text to the model as-is and does
 * not run the command, so the command file is expanded here. No shell is used and
 * --auto is never passed: anything that would ask is refused.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const COMMANDS = ["research-refresh", "experiment-review", "plan-diff", "defect-hunt"];
const USAGE = `Usage: node scripts/opencode/run.mjs <${COMMANDS.join("|")}> [args...] [--dry-run] [--model provider/model]`;
const root = fileURLToPath(new URL("../..", import.meta.url));

function fail(message, code = 2) {
  console.error(message);
  process.exit(code);
}

const [name, ...rest] = process.argv.slice(2);
if (!COMMANDS.includes(name)) fail(USAGE);

let model;
let dryRun = false;
const words = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === "--dry-run") dryRun = true;
  else if (rest[i] === "--model") {
    model = rest[++i];
    if (!model || model.startsWith("-")) fail(USAGE);
  }
  else words.push(rest[i]);
}

const source = readFileSync(join(root, ".opencode/commands", `${name}.md`), "utf8").replaceAll("\r\n", "\n");
const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source) ?? fail(`${name}: no frontmatter`);
const agent = /^agent: (\S+)$/m.exec(head)?.[1] ?? fail(`${name}: no agent`);
// Shell blocks would run outside the agent's permissions, so none are supported.
if (body.includes("!`")) fail(`${name}: !\`command\` blocks are not supported by this runner`);
const prompt = body.trim().replaceAll("$ARGUMENTS", () => words.join(" "));

/** On Windows an npm install is a .cmd shim, which only a shell can run: start its target instead. */
function resolveBin() {
  const override = process.env.OPENCODE_BIN;
  if (override) return /\.m?js$/.test(override) ? [process.execPath, override] : [override];
  if (process.platform !== "win32") return ["opencode"];
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    if (existsSync(join(dir, "opencode.exe"))) return [join(dir, "opencode.exe")];
    const shim = join(dir, "opencode.cmd");
    if (!existsSync(shim)) continue;
    const target = /"%(?:~dp0|dp0%)\\?([^"]*opencode[^"]*)"/i.exec(readFileSync(shim, "utf8"))?.[1];
    if (!target) fail(`Cannot read the target of ${shim}. Set OPENCODE_BIN to opencode.exe.`, 1);
    const path = join(dir, target);
    return path.endsWith(".exe") ? [path] : [process.execPath, path];
  }
  return fail("opencode not found on PATH. Set OPENCODE_BIN.", 1);
}

const research = join(root, "docs/research");
// The research is private and not in git, so a fresh checkout does not have it.
if (!dryRun && ["research-refresh", "plan-diff"].includes(name) && !statSync(research, { throwIfNoEntry: false })?.isDirectory()) {
  fail(`${name} needs the private docs/research/ folder. Copy it into this checkout first.`);
}

// A preview must work where OpenCode is not installed.
const [bin, ...prefix] = dryRun ? [process.env.OPENCODE_BIN || "opencode"] : resolveBin();
// --standalone: a private server that inherits this environment and ends with the run.
const args = [...prefix, "run", "--standalone", "--agent", agent, "--title", `daily: ${name}`];
if (model) args.push("--model", model);
args.push(prompt);

if (dryRun) {
  console.log(`${JSON.stringify([bin, ...args.slice(0, -1), "<prompt>"])}\n\n${prompt}`);
  process.exit(0);
}

// PWD would override cwd in OpenCode. An empty TEST_DATABASE_URL stops Vitest's
// global setup from reading .env.local and migrating the test database.
const env = { ...process.env, TEST_DATABASE_URL: "" };
delete env.PWD;

/** The agent may edit all of docs/research/, so a refresh is checked against the one file it was given. */
const fingerprint = () => new Map(name !== "research-refresh" ? [] : readdirSync(research, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name))
  .map((path) => [path, createHash("sha256").update(readFileSync(path)).digest("hex")]));
const before = fingerprint();
function strayEdits() {
  const after = fingerprint();
  const allowed = [join(root, words.join(" ")), join(research, "budget.md")];
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((path) => before.get(path) !== after.get(path) && !allowed.includes(path));
}

const child = spawn(bin, args, {
  cwd: root,
  env,
  stdio: ["ignore", "inherit", "inherit"],
  detached: process.platform !== "win32",
});
const wanted = Number(process.env.OPENCODE_TIMEOUT_MS);
// setTimeout fires at once above 2^31 - 1.
const timeoutMs = wanted > 0 && wanted < 2 ** 31 ? wanted : 20 * 60_000;
let timedOut = false;
const killTree = () => {
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"]);
  else process.kill(-child.pid, "SIGKILL");
};
const timer = setTimeout(() => {
  timedOut = true;
  killTree();
}, timeoutMs);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, killTree);
child.on("error", (error) => fail(`Could not start opencode: ${error.message}`, 1));
child.on("exit", (code) => {
  clearTimeout(timer);
  if (timedOut) fail(`opencode timed out after ${timeoutMs} ms`, 124);
  const stray = strayEdits();
  if (stray.length) fail(`research-refresh changed files it was not given:\n${stray.join("\n")}`, 3);
  process.exit(code ?? 1);
});
