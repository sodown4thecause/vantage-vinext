import { defineConfig } from "wxt";
import { MANIFEST_PERMISSIONS } from "./src/lib/manifest-contract";

// The lead magnet requests a single permission — sidePanel — and no host
// permissions. The forbidden-permission and host lists are pinned in
// `src/lib/manifest-contract.ts` and audited against the built manifest.
export default defineConfig({
  manifest: {
    name: "ContextForDev Lead Magnet",
    description:
      "Turn a founder's own URL and excerpt into a one-question, one-evidence, one-community brief — offline, with no page capture.",
    permissions: [...MANIFEST_PERMISSIONS],
    host_permissions: [],
  },
});
