> **Archived reference: not an active plan.** See the [current product frame](../../product-frame.md) and [delivery board](https://github.com/users/sodown4thecause/projects/4).

# Workspace console frame — GTM/SEO/GEO/Content lanes

**Date:** 2026-11-09
**Status:** approved in session
**Scope:** UI shell for the four agentic workspace tabs. No backend, no resource changes.

## Intent
Port the workspace console frame (sidebar + four lane tabs) so the workspace is a navigable console over its owning agents, not a single fragment. GTM keeps real content; SEO/GEO/Content are honest placeholders driven by `lib/agents/roster.ts`.

## Goals / non-goals
- Goals: four-tab nav (GTM/SEO/GEO/Content) with `aria-current`, skip link, responsive layout; real GTM page inside the frame; placeholder pages for other lanes listing owning agents and `implemented|planned` from the roster; preserve existing `?workspaceId` flow and fail-closed auth.
- Non-goals: `json-render` catalogs/SpecStream, `WorkspaceClient` chat, SEO/GEO/Content real UIs, DataForSEO/GSC wiring, agent-DO/runtime changes, new deps, new Cloudflare resources.

## Approaches
1. **Route-based pages + shared `<WorkspaceFrame>`** (picked): `/workspace`, `/workspace/seo`, `/workspace/geo`, `/workspace/content`. Matches source nav later slices extend; each lane is an independent route. Trade-off: a few small route files.
2. Query `?tab=` switcher: fewer files, but diverges from the nav contract future slices and deep links need. Rejected.

## Design
- `components/workspace-frame.tsx`: port of source frame, Tailwind-only (vinext has Tailwind, no CSS modules). Props: `children, workspaceId, active: "gtm"|"seo"|"geo"|"content", title?`. Skip link to `#main`, `<nav aria-label="Workspace lanes">` with `aria-current="page"`, GTM tools links (placeholders/routes as they exist), mobile horizontal scroll.
- `app/workspace/page.tsx`: keep existing data fetching/auth; render body inside `<WorkspaceFrame active="gtm" workspaceId=…>`.
- `app/workspace/{seo,geo,content}/page.tsx`: server components that read `workspaceId`, enforce same auth gate, render `<WorkspaceFrame active=…>` with a `LanePlaceholder` fed by `rosterByTab(tab)` showing each agent's `owns` and status. No 404s.
- `lib/agents/roster.ts`: already the source of truth; add no data, just consume it.
- Accessibility: landmark roles, visible focus (Tailwind ring), `aria-current`, skip link, headings per lane.

## Left to the builder
Exact Tailwind classes (match existing `slate-*` tokens already used), mobile breakpoint, and whether to keep the "GTM tools" secondary nav minimal (links only to routes that exist now: `/workspace`; others omitted rather than dead).
