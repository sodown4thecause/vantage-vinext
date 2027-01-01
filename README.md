# ContextForDev (Vantage)

Vantage helps developers, vibecoders and technical founders find the Reddit, X and Hacker News conversations worth joining after they ship. It also helps with SEO and with how AI answers describe your product.

**You write and post every reply.** Vantage never posts, replies, votes or messages anyone.

[contextfor.dev](https://contextfor.dev) is the hosted service. This repository is its next version and does not run that site yet.

## What it does

- **A short queue of threads.** Each comes with the original post, why it was picked, and checks on what you can honestly claim. "No reply needed" is a valid answer.
- **One inbox** for threads, questions and results, with each post shown in the style of the site it came from.
- **A chat that knows your product.** It sets up your profile, suggests what to ask, and answers ten business questions with charts, such as whether AI answers mention you or which threads led somewhere. Figures that do not come from your data are marked.
- **Search Console and AI answer checks**, using only your own workspace's data. Paid checks show the cost and wait for your approval.
- **Guidance with sources** for SEO, AI search and replying, including where experts disagree.

Learning from your own choices and corrections is the part we still have to prove.

## Where it stands

January 2027 is for building. A 28-day test on our own product runs from 1 to 28 February, with a verdict on 1 March. See the [plan](docs/nextroad.md) and [roadmap issue #181](https://github.com/sodown4thecause/vantage-vinext/issues/181).

Billing, scheduled jobs and agent sign-in are built but switched off.

## How it is built

| Part | Used for |
| --- | --- |
| [vinext](https://github.com/cloudflare/vinext) on Cloudflare Workers | The app, scans and queues |
| [Neon](https://neon.com) Postgres and Functions | All customer and evidence data, scheduled jobs |
| [Better Auth](https://better-auth.com), with its Agent Auth plugin | Sign-in for people and for agents |
| [json-render](https://json-render.dev) | Chat charts, post cards and approvals, from fixed component lists |
| [treg](https://treg.to) | Search and data providers, with cost tracked per customer |
| [Polar](https://polar.sh) | Billing |

## Development

Use the Node version in [CI](.github/workflows/ci.yml) and the pnpm version in `package.json`. Work in an isolated worktree.

```sh
pnpm install --frozen-lockfile
pnpm dev            # run locally
pnpm typecheck
pnpm test           # main test suite
pnpm test:workers   # Cloudflare runtime tests
pnpm build
pnpm test:smoke     # needs the built Worker running
```

`pnpm test:db` needs a disposable `TEST_DATABASE_URL`. Never point tests at production. Running your own copy is not supported.

`pnpm deploy` is turned off on purpose. Staging uses `pnpm deploy:staging`; read the [staging guide](docs/staging-dogfood.md) first.

## Finding your way

- [Docs index](docs/README.md): every guide, including onboarding, inbox, Search Console, usage billing and automations
- [Product decisions](docs/product-frame.md) and the [cutover runbook](docs/cutover.md)
- [Issues](https://github.com/sodown4thecause/vantage-vinext/issues) define the work; the [project board](https://github.com/users/sodown4thecause/projects/4) shows its status
- [AGENTS.md](AGENTS.md): rules for coding agents and worktrees
- [Parity inventory](docs/parity.md): history only
