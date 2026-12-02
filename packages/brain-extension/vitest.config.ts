import { defineConfig } from "vitest/config";

// Brain-extension unit tests run in a plain Node environment. Relative imports
// keep them independent of the root `@` alias so both this config and the root
// suite (`vitest.config.ts`) can run them.
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
