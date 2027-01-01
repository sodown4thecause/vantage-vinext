import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, it } from "vitest";

// `neon deploy` bundles each function with esbuild, which tsx already brings in.
const require = createRequire(createRequire(import.meta.url).resolve("tsx/package.json"));
const { build } = require("esbuild") as { build: (options: Record<string, unknown>) => Promise<unknown> };
const sources = [...readFileSync("neon.ts", "utf8").matchAll(/source: "(functions\/\w+\.ts)"/g)].map((match) => match[1]!);

// Nothing is external, so a web-only import such as next/headers fails here as it does on deploy.
it("bundles every Neon function", async () => {
  expect(sources.length).toBeGreaterThan(10);
  const errors = await build({
    entryPoints: sources, outdir: "unused", bundle: true, write: false, logLevel: "silent", platform: "node", format: "esm",
  }).then(() => [], (error: { errors: { text: string; location?: { file: string } }[] }) =>
    error.errors.map(({ text, location }) => `${location?.file}: ${text}`));
  expect(errors).toEqual([]);
}, 60_000);
