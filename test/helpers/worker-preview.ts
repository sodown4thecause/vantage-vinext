import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Boots the Worker that `pnpm build` produced, in workerd, through the same
 * `vite preview` path a human would use (`pnpm start`). No new dependency, no
 * Neon, no secrets: the probe only needs the runtime to answer HTTP.
 *
 * Boot failures throw. A smoke lane that skips when the server will not start
 * would be green by absence, which is the exact failure mode issue #30 exists
 * to stop.
 */

const PORT = 4517;
const BASE = `http://127.0.0.1:${PORT}`;
const BOOT_TIMEOUT_MS = 60_000;

export type PreviewServer = {
  fetch(path: string, init?: RequestInit): Promise<Response>;
  stop(): Promise<void>;
};

function outputDir(): string {
  return resolve(".cloudflare/output/v0/workers/default");
}

export async function startPreviewServer(): Promise<PreviewServer> {
  if (!existsSync(outputDir())) {
    throw new Error(
      `No built Worker at ${outputDir()} — run \`pnpm build\` before \`pnpm test:smoke\`.`,
    );
  }

  const child: ChildProcess = spawn(
    resolve("node_modules/.bin/vite"),
    ["preview", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let log = "";
  const capture = (chunk: Buffer) => {
    log = (log + chunk.toString()).slice(-8_000);
  };
  child.stdout?.on("data", capture);
  child.stderr?.on("data", capture);

  const stop = async (): Promise<void> => {
    child.stdout?.destroy();
    child.stderr?.destroy();
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>((done) => child.once("exit", () => done()));
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    await exited;
    clearTimeout(timer);
  };

  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `vite preview exited before the Worker answered:\n${log}`,
      );
    }
    try {
      // Always 400 without a workspaceId, and it never touches the database,
      // so it is a cheap "the runtime is up" probe.
      const res = await fetch(`${BASE}/api/workspace/artifacts`, {
        signal: AbortSignal.timeout(1_500),
      });
      if (res.status === 400) {
        return { fetch: (path, init) => fetch(`${BASE}${path}`, init), stop };
      }
    } catch {
      // Not listening yet.
    }
    await new Promise((done) => setTimeout(done, 500));
  }

  await stop();
  throw new Error(
    `Worker did not answer within ${BOOT_TIMEOUT_MS / 1_000}s:\n${log}`,
  );
}
