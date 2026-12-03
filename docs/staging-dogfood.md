# Staging dogfood deployment

## What is disabled

\`pnpm deploy\` is intentionally disabled and must never target the unsuffixed
\`vantage-vinext\` Worker. It refuses unconditionally, with no exceptions.

## The real staging command

\`pnpm deploy:staging\` (OD-1 spec, approved 3 Dec 2026) is the only deploy
path. It runs \`scripts/staging-target-preflight.mjs\` via tsx, which refuses
unless **all** of the following hold:

1. \`VANTAGE_CF_TARGET=staging\` is set **explicitly** in the environment.
   Unset means production, so the command never relies on the default.
2. \`STAGING_DEPLOY_APPROVED\` is set in the deploy environment. This approval
   marker is held **outside the repo**: merging code or the PR can never enable
   a deploy on its own. You set it (e.g. \`STAGING_DEPLOY_APPROVED=1\`) only when
   you intend a deploy.
3. The evaluated staging config (\`cloudflare.config.ts\`) is the approved
   shape: every resource name \`-staging\`-suffixed, one manual queue consumer
   (\`vantage-scan-jobs-staging\` → \`vantage-scan-jobs-dlq-staging\`), **no cron
   trigger**, **no Workflow resource**, **no \`SCAN_WORKFLOW\` binding**.
4. \`BETTER_AUTH_URL\` and \`NEXT_PUBLIC_APP_URL\` are set and point at the
   staging Worker's default \`workers.dev\` host
   (\`vantage-vinext-staging.<account>.workers.dev\`). No DNS change is
   involved; a custom route would be a separate approval.

Before executing anything the command prints the exact resource delta —
Worker, queue, DLQ, bindings, triggers, route, and the note that \`cf deploy\`'s
default \`--provision\` creates the staging queue and DLQ on first deploy — so
the deploy log is its own record. It then builds via \`pnpm build\` and deploys
with \`cf deploy --prebuilt\` (confirmed against cf 1.0.0-beta.28's own help:
\`--prebuilt\` deploys existing Build Output without rebuilding).

### Secrets and vars at deploy time

Secret values are never read, printed, or stored by the command. Pass a
secrets file to cf (JSON or .env format):

\`\`\`sh
VANTAGE_CF_TARGET=staging \
STAGING_DEPLOY_APPROVED=1 \
BETTER_AUTH_URL=https://vantage-vinext-staging.<account>.workers.dev \
NEXT_PUBLIC_APP_URL=https://vantage-vinext-staging.<account>.workers.dev \
pnpm deploy:staging -- --secrets-file=<path-to-staging-secrets>
\`\`\`

Required at deploy: \`DATABASE_URL\` (the fresh staging Neon branch — never
production), fresh \`BETTER_AUTH_SECRET\`/\`AUTH_SECRET\`, and the two URL vars
above. Deferred by the approved spec: \`RESEND_API_KEY\` (real OTP email needs
separate approval; without it passwordless sign-in is blocked on staging),
collection-provider keys, and PostHog. \`VANTAGE_PAID_PROVIDERS_ENABLED\` is
never set by anyone.

### Preflight only

\`pnpm preflight:staging\` runs every check and prints the delta with
\`--preflight-only\`: nothing is built or deployed. Use it to rehearse.

## Approval-gate flow

Spec approved (OD-1) → PR merged → **you** set \`STAGING_DEPLOY_APPROVED\` →
**you** give the explicit go for the first run. Every deploy after that uses
the same command and logs its resource delta. The repo alone can never deploy.

No Cloudflare or Neon resource is created by merging anything: provisioning
happens only when the gated command actually runs, on your explicit go, and
creates only the approved suffixed resources. Staging never points at
production data.
