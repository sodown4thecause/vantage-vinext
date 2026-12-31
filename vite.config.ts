import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import vinext from "vinext";
import contentCollections from "@content-collections/vite";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  resolve: {
    alias: {
      // Unused by us and it crashes on load in the Worker; see the stub.
      "@simplewebauthn/server": fileURLToPath(new URL("./lib/auth/webauthn-stub.ts", import.meta.url)),
    },
  },
  plugins: [
    // In-repo MDX blog collections (issue #5): compiles content/blog/*.mdx
    // and aliases the generated module as "content-collections". Runs in
    // Node during dev/build; no Cloudflare binding involved.
    contentCollections(),
    vinext(),
    cloudflare({
      viteEnvironment: {
        name: "rsc",
        childEnvironments: ["ssr"],
      },
    }),
  ],
});
