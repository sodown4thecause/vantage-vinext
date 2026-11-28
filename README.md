# ContextForDev

[contextfor.dev](https://contextfor.dev) is the hosted SaaS for dev-tool builders who need to find the right technical conversations after shipping. This repository is the vinext successor to the OpenNext app; it is not authorization to move the production domain.

**Start here:** [private delivery board](https://github.com/users/sodown4thecause/projects/4) for status, [GitHub Issues](https://github.com/sodown4thecause/vantage-vinext/issues) for implementation contracts, [product frame](docs/product-frame.md) for decisions, and [cutover runbook](docs/cutover.md) before deploying. [AGENTS.md](AGENTS.md) sets the worktree and approval rules.

## What we are shipping

A short queue of relevant developer conversations with source context, claim receipts, and a legitimate **no reply needed** outcome. Humans decide what to write or post. The differentiator to prove is workspace-specific learning from approved comment choices and corrections, not merely collecting more threads. The extension and skill are acquisition and trust surfaces; the service stays managed.

## Development

Use the pnpm version in package.json and the Node version in CI. Run these on an isolated worktree; provider and account flows are not part of the local fixture check.

1. `pnpm install --frozen-lockfile`
2. `pnpm typecheck`, `pnpm test`, `pnpm test:workers`, and `pnpm run build`
3. `pnpm test:smoke` against the built Worker, or `pnpm dev` for local development.

Database-dependent suites require a disposable `TEST_DATABASE_URL`. Never point tests at production. See [CI](.github/workflows/ci.yml) and the runbook for environment checks. Local setup is not a supported self-hosting product.

## Historical references

[Parity inventory](docs/parity.md) and [docs index](docs/README.md) preserve implementation history. Older slice numbers, Directus, auth alternatives, broad four-lane parity and anonymous audit proposals do not define current work.
