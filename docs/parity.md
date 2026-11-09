Status: inventory only, no measurements yet.

# OpenNext parity baseline (vinext rebuild)

This file is the behavioral baseline contract for the clean-room `vantage-vinext` rebuild. It does **not** describe intended behavior from memory: the route inventory and request/response shapes below come from the OpenNext source snapshot recorded here. Measured numbers (latency, payload, CPU) are **unknown** until captured against a deployed OpenNext baseline; do not guess them.

- **Baseline source (inventory/shapes):** `sodown4thecause/vantage` @ `71c667aef99573b32ea690255318ddbac727869a` (`~/work/repos/vantage-opennext`, shallow clone, 2026-11-08)
- **This repo:** `sodown4thecause/vantage-vinext` (vinext on Cloudflare Workers)
- **Contract fixture:** [`test/fixtures/parity/contracts.json`](../test/fixtures/parity/contracts.json)
- **Contract test:** [`test/parity-routes.contract.test.ts`](../test/parity-routes.contract.test.ts) — pins baseline exports for these routes; unported routes are explicit pending gaps, ported routes fail CI if their exported handlers drift from the baseline.

## Pinned routes (8)

Selection covers the user-specified high-value surfaces: auth callback, workspace reads/flow, scan trigger, and external-agent/MCP surfaces. Not an exhaustive 61-route inventory.

| # | Method(s) | Path | Auth | Request shape | Response shape | Baseline measure |
|---|---|---|---|---|---|---|
| 1 | GET, POST | `/api/auth/[...path]` | Public; delegated to Neon Auth handler (session-mutating). | Path-driven; handler delegated to `auth.handler()` at request time. | Status/content/body delegated to auth provider (opaque). | unknown |
| 2 | GET, POST | `/api/workspace/first-scan` | `authorizeWorkspace`; unauthorized returns 404 to avoid leaking existence. | GET query `workspaceId` (uuid). POST JSON `{ workspaceId: uuid }`. | GET 200 JSON `{ run: {status,read,relevant,picked,costUsd,capped,startedAt,finishedAt}\|null, nextScanAt:string(ISO), timeZone:string, scanHealth, reason:string }`, `cache-control: no-store`; 503 on status unavailable. POST 202 JSON `{ status }` (503 when `status==="failed"`). | unknown |
| 3 | GET, POST | `/api/workspace/artifacts` | `authorizeWorkspace`; 400 invalid, 403 forbidden. | GET query `workspaceId` (uuid). POST JSON `{ workspaceId:uuid, lane:enum(SAVED_ARTIFACT_LANES), title:string(1-200), blocks:blockListSchema }`. | GET 200 JSON `{ artifacts: array }`. POST 201 JSON `{ artifact: object }`; 409 `{ error:"limit_reached", message }` at `MAX_SAVED_ARTIFACTS`. | unknown |
| 4 | DELETE | `/api/workspace/artifacts/[id]` | `authorizeWorkspace`; 400 invalid, 403 forbidden, 404 not found. | Params `id` (uuid), query `workspaceId` (uuid). | 204 no body on delete; 404 JSON `{ error:"not_found" }`. | unknown |
| 5 | POST | `/api/workspace/interview` | `authorizeWorkspace`; 400/403/404/409 by state. | JSON `{ workspaceId:uuid, conversationId?:uuid, answer?:string(1-8000), confirm?:{productDescription?,targetCustomer?,competitors?,communities?,keywords?}, timeZone?:string }` — send `answer` xor `confirm`. | 200 JSON interview response `{ conversationId, complete:boolean, ... }` (includes `rejected/message/prompt/draft/answers` on rejected path); 409 `already_complete`. | unknown |
| 6 | POST, GET, DELETE | `/api/mcp` | Bearer MCP token + workspace scoping; 404 when agent registration disabled. Not session-auth. | POST JSON-RPC/MCP message (bearer required). | POST 200/4xx JSON-RPC/MCP envelope; GET/DELETE 404/405 (stateless, no server-initiated SSE). `cache-control: no-store` on quota errors. | unknown |
| 7 | GET | `/auth.md` | Public discovery document (404 when agent registration disabled; 503 when origin unconfigured). | none. | 200 `text/markdown; charset=utf-8` body (agent registration/auth skill doc), `cache-control: public, max-age=300`. | unknown |
| 8 | POST | `/api/public/ping` | Guarded public, **test/staging only**: 404 unless `ENABLE_PUBLIC_PING==="true"` (never gate on `NODE_ENV`). | none (guarded). | 200 JSON `{ ok: true }` when enabled+allowed; guard error JSON/status otherwise. | unknown |

## Ported so far

| Baseline route | vinext implementation | Evidence |
|---|---|---|
| `GET,POST /api/workspace/first-scan` | `app/api/workspace/first-scan/route.ts` behind `lib/scan` (`ScanService`); page at `app/workspace/page.tsx` | `test/first-scan-route.test.ts`, `test/workspace-page.test.ts`, parity contract test |
| `GET,POST /api/workspace/artifacts` | `app/api/workspace/artifacts/route.ts` behind `lib/workspace` (`ArtifactsService`, ported `blocks.ts` schemas); saved-items section on `app/workspace/page.tsx` | `test/artifacts-route.test.ts`, `test/workspace-page.test.ts`, parity contract test |
| `DELETE /api/workspace/artifacts/[id]` | `app/api/workspace/artifacts/[id]/route.ts` behind `lib/workspace` (`ArtifactsService.delete`) | `test/artifacts-route.test.ts`, parity contract test |
| `POST /api/workspace/interview` | `app/api/workspace/interview/route.ts` behind `lib/interview` (`InterviewStore`; memory adapter, Neon later) | `test/interview-route.contract.test.ts`, parity contract test |
| `GET /auth.md` | `app/auth.md/route.ts` + `app/.well-known/oauth-protected-resource/route.ts` + `app/.well-known/oauth-authorization-server/route.ts` behind `lib/agent` | `test/agent-auth-surface.test.ts`, parity contract test |


The data adapters (`lib/scan/memory-repository.ts`, `lib/workspace/memory-backend.ts`) are in-memory and selected only by `VANTAGE_BACKEND=memory`; the production default fails closed (no caller is authorized), so nothing is invented before Slice 3 wires Neon.

## Measurement policy

- Record `unknown` rather than estimating. Fill a cell only with a number captured from the OpenNext baseline deployment (method: cold/warm latency p50/p95, response payload bytes, Worker CPU/request where available) and note the capture date/environment.
- Add rows only for routes that carry traffic, money, or external-agent contracts; do not grow this into a prose inventory.
- When a pinned route is intentionally diverged in the vinext port, record the divergence reason in the implementing PR and update the fixture/contract test in the same change.

## Next parity work

- Capture real baseline numbers against OpenNext staging and replace `unknown` cells.
- Extend pins only when a new slice touches an external contract (billing/webhooks, draft posting, collector triggers) — keep it targeted.
- Slice 2 should port vertically (one route + its page/test) so each pin turns green with evidence, not as a horizontal batch.
