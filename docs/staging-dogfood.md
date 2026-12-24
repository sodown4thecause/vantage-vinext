# Staging dogfood deployment

## What is disabled

`pnpm deploy` is intentionally disabled and must never target the unsuffixed
`vantage-vinext` Worker. It refuses unconditionally, with no exceptions.

## The real staging command

`pnpm deploy:staging` (OD-1 spec, approved 3 Dec 2026) is the only deploy
path. It runs `scripts/staging-target-preflight.mjs` via tsx, which refuses
unless **all** of the following hold:

1. `VANTAGE_CF_TARGET=staging` is set **explicitly** in the environment.
   Unset means production, so the command never relies on the default.
2. The working tree is clean. Preflight refuses a dirty tree so the approval
   token matches the commit that will actually be built and deployed.
3. `STAGING_DEPLOY_APPROVED` equals the deterministic approval token preflight
   derives from the HEAD SHA plus the canonical evaluated staging config and
   prints. This token is a **typo/configuration guard, not the only
   authorization**: the marker still lives outside the repo, merging code or
   the PR can never enable a deploy on its own, and you still give the
   explicit go. Rerun preflight after any commit or config change to get the
   current token.
4. The evaluated staging config (`cloudflare.config.ts`) is exactly the
   approved shape: worker name `vantage-vinext-staging`; exactly one queue
   trigger deep-equal to the staging queue settings
   (`vantage-scan-jobs-staging` → `vantage-scan-jobs-dlq-staging`); **no cron
   trigger**, **no Workflow export/resource or `SCAN_WORKFLOW` binding**, no
   domains/routes/tail consumers/unsafe fields; env keys exactly `ASSETS` and
   `SCAN_QUEUE`, with `SCAN_QUEUE` targeting the suffixed staging queue.
5. Deploy mode requires an existing, readable `--secrets-file` (JSON object
   or `.env` format) containing `DATABASE_URL`, one of
   `BETTER_AUTH_SECRET`/`AUTH_SECRET`, `BETTER_AUTH_URL`, and
   `NEXT_PUBLIC_APP_URL`. Preflight reads the file for validation and logs
   key names only — never values. If any key declared in the secrets file is
   also present in `process.env`, the command refuses rather than letting a
   shell value (for example `DATABASE_URL`) override the file.
6. `BETTER_AUTH_URL` and `NEXT_PUBLIC_APP_URL` — validated from the secrets
   file when one is supplied, otherwise from the environment in
   `--preflight-only` — must point at the staging Worker's default
   `workers.dev` host (`vantage-vinext-staging.<account>.workers.dev`). No DNS
   change is involved; a custom route would be a separate approval. Only hosts
   are reported; full values are never printed.

Before executing anything the command prints the approval token and the exact
resource delta derived from the evaluated config — Worker, queue, DLQ,
bindings, triggers, observability, placement, route, and the note that
`cf deploy`'s default `--provision` creates the staging queue and DLQ on first
deploy — so the deploy log is its own record. It then builds via `pnpm build`
and deploys with `cf deploy --prebuilt` (confirmed against cf 1.0.0-beta.28's
own help: `--prebuilt` deploys existing Build Output without rebuilding).
Secret values are never read into output, printed, or stored by the command.

### Secrets and vars at deploy time

Pass a secrets file to cf (JSON or .env format). URL vars must be declared in
that file because that is what gets uploaded to the Worker:

```sh
cat > /tmp/staging-secrets.env <<'EOF'
DATABASE_URL=<fresh-staging-neon-branch-url>
BETTER_AUTH_SECRET=<fresh-random-secret>
BETTER_AUTH_URL=https://vantage-vinext-staging.<account>.workers.dev
NEXT_PUBLIC_APP_URL=https://vantage-vinext-staging.<account>.workers.dev
INVITE_REQUIRED=true
SIGNUP_ALLOWLIST=<pilot-invite-emails>
VANTAGE_OTP_DELIVERY=log
EOF

VANTAGE_CF_TARGET=staging \
STAGING_DEPLOY_APPROVED=<token printed by preflight> \
pnpm deploy:staging -- --secrets-file=/tmp/staging-secrets.env
```

Required at deploy: `DATABASE_URL` (the fresh staging Neon branch — never
production), fresh `BETTER_AUTH_SECRET`/`AUTH_SECRET`, and the two URL vars
above. Deferred by the approved spec: `RESEND_API_KEY` (real OTP email needs
separate approval; without it passwordless sign-in is blocked on staging),
collection-provider keys, and PostHog. `VANTAGE_PAID_PROVIDERS_ENABLED` is
never set by anyone. Do not export a secrets-file key (especially
`DATABASE_URL`) in the shell while deploying: preflight refuses that overlap.

### Preflight only

`pnpm preflight:staging` runs every check and prints the approval token and
resource delta with `--preflight-only`: nothing is built or deployed. Use it
to rehearse. It does not require `STAGING_DEPLOY_APPROVED` (it prints the
expected token for you to set), but if you pass `--secrets-file=<path>` it
validates that file exactly as a real deploy would; without one it validates
the URL vars from the environment.

```sh
VANTAGE_CF_TARGET=staging \
BETTER_AUTH_URL=https://vantage-vinext-staging.<account>.workers.dev \
NEXT_PUBLIC_APP_URL=https://vantage-vinext-staging.<account>.workers.dev \
pnpm preflight:staging
```

## Approval-gate flow

Spec approved (OD-1) → PR merged → **you** set `STAGING_DEPLOY_APPROVED` to
the token preflight prints for that exact clean HEAD and config → **you** give
the explicit go for the first run. Every deploy after that uses the same
command and logs its approval token and resource delta. The repo alone can
never deploy.

No Cloudflare or Neon resource is created by merging anything: provisioning
happens only when the gated command actually runs, on your explicit go, and
creates only the approved suffixed resources. Staging never points at
production data.

## Non-production crawler policy

When served from the staging `workers.dev` host (or any origin other than
`https://contextfor.dev`), `/robots.txt` returns `Disallow: /`, `/sitemap.xml`
is empty, and both routes plus page metadata carry noindex directives.
Production behavior is unchanged.
