import { defineConfig } from "vite";
import vinext from "vinext";
import contentCollections from "@content-collections/vite";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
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
