# Handoff

## Slice 5 — MDX blog pipeline (opencode, 8 Nov, branch slice-5-blog-mdx)
- PR #18 open, CI green, marked ready; not merged (coordinator merges). Worktree ~/work/trees/blogslice.
- @content-collections/mdx + vite plugin in vite.config.ts; MDX rendered to static HTML in Node at content-build time (lib/blog/render-mdx.ts) because workerd forbids the `new Function` runtime renderer.
- /blog index + /blog/[slug]; client-zero placeholder post at content/blog/client-zero.mdx.
- Empty-content covered twice: test/blog-empty.test.ts (zero posts render) and manual `vite build` with zero MDX files — both pass.
- Humanizer deliberately not run; PR body records blader/humanizer as the post-draft pass for real drafts (draft: true until then).
- pnpm-workspace.yaml now allowlists esbuild (CI failed with ERR_PNPM_IGNORED_BUILDS without it).
- types/content-collections.d.ts is an ambient stand-in so CI typecheck passes before codegen; vitest uses oxc jsx automatic + stubs for next/link, next/navigation, content-collections.
- cloudflare.config.ts untouched; no bindings/resources; no servers left running.
