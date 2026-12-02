import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Separate from vite.config.ts so the vinext/Cloudflare build stays untouched.
export default defineConfig({
  // Vite 8 (rolldown) reads JSX transform settings from `oxc`, not `esbuild`.
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
      // Test double for the generated MDX collection: defaults to zero posts
      // (the empty-content case); individual tests vi.mock it with fixtures.
      "content-collections": fileURLToPath(
        new URL("./test/stubs/content-collections.ts", import.meta.url),
      ),
      // Minimal Next shims so app pages render in a plain node environment.
      "next/link": fileURLToPath(new URL("./test/stubs/next-link.ts", import.meta.url)),
      "next/navigation": fileURLToPath(
        new URL("./test/stubs/next-navigation.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.{ts,mts}", "packages/*/test/**/*.test.{ts,mts}"],
    // DO tests run in workerd via vitest.workers.config.ts; keep them out of
    // the Node lane, which has no cloudflare:test module.
    exclude: ["test/workers/**"],
    setupFiles: ["./test/setup.ts"],
    // Applies pending migrations once, so a single database test file runs on a
    // valid schema even when the migration test has not run first.
    globalSetup: ["./test/global-setup.ts"],
    // The database tests share one test database; the migration test resets it,
    // so files run in order rather than concurrently.
    fileParallelism: false,
  },
});
