# Blog content

In-repo MDX, compiled by `@content-collections/mdx` (see `content-collections.ts`
and `vite.config.ts`). No external CMS, no env vars, no Cloudflare bindings.

One post per file: `content/blog/<slug>.mdx`. An empty directory is valid —
`/blog` renders an empty state and the build must not crash (covered by
`test/blog-empty.test.ts`).

Frontmatter:

| Field | Required | Notes |
| --- | --- | --- |
| `title` | yes | |
| `description` | yes | Used for metadata and the index listing |
| `date` | yes | `YYYY-MM-DD` |
| `author` | no | Defaults to `ContextForDev` |
| `tags` | no | List of kebab-case tags |
| `draft` | no | `true` keeps the file in the repo but off the site |

## Drafting pipeline (agents draft, Liam posts)

New posts come from the Content tab's `BlogDraftAgent`: brief → KB-grounded
draft → **blader/humanizer** rubric (meaning-preserving rewrite, never
AI-detector evasion) → MDX draft here for Liam to review and post. Do not
commit unhumanized agent drafts as published posts; set `draft: true` until
the humanizer pass and Liam's review have happened.
