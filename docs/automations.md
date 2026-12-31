# Automations

Everything that runs on its own for the Client Zero month, how to turn it on, and how to turn it off. Written 30 December 2026.

**Nothing here is deployed yet.** The code is tested offline and against a local copy of the database. Live model calls and the Neon deployment have not been tried.

| Part | Runs a day | Where | Guide |
|---|---|---|---|
| Experiment runner | 10 | Neon Functions | below |
| Aside routines | 10 | Aside on Liam's computer | [aside-routines.md](aside-routines.md) |
| OpenCode commands | when you run them | Your computer | [below](#opencode-daily-loop) |

What none of it can do: post, vote, message, change product behaviour, or raise a spending limit.

## The daily loop

Times are for the day after UTC midnight, which is 10:00 AEST.

| Function | When (UTC) | AEST | What it does |
|---|---|---|---|
| `experimentrunner` | 01:40, then every 2 hours to 19:40 | 11:40 to 05:40 | Runs the next experiment and stores a result |
| `routineingest` | 25 past each hour | same | Checks queued Aside results and stores them |
| `budgetguard` | 5 past each hour | same | Adds up spend and blocks more experiment calls to a provider that reached its limit |
| `icpsignaldigest` | 00:35 | 10:35 | Yesterday's saved threads and decisions, as totals only |
| `gscopportunities` | Monday 00:45 | 10:45 | Page ideas from each workspace's own Search Console data |
| `experimentreport` | 00:50 | 10:50 | Yesterday's report: what ran, won, could be promoted, and cost |
| `competitorwatch` | Monday 01:15 | 11:15 | Notes changes on competitor pricing and changelog pages |
| `tregusage` | 03:10 | 13:10 | Checks each customer's paid calls against treg, and sends them to Polar when billing is on. Its own switch: [usage-billing.md](usage-billing.md) |
| `expertguidance` | 02:20 | 12:20 | Researches three advice topics: Exa finds pages (Firecrawl if it fails), Firecrawl reads them. Its own switch: [expert-guidance.md](expert-guidance.md) |

The experiment runner never runs the same slot twice. If Neon delivers `competitorwatch` again, it can check the pages again, inside the same daily limit, but it stores a change once. The Cloudflare Worker is still the only thing that starts scans.

## The experiments

Ten run on Neon, one per slot. Hypotheses, metrics and rules are in `lib/experiments/registry.ts`.

| Experiment | Question | Needs |
|---|---|---|
| `gate-threshold-strict` | Does a stricter gate show better threads? | 30 labels; uses the newest 30 |
| `jev-vs-openjev` | Which model's confidence is more accurate? | 30 threads labelled and scored by both |
| `basket-a-reply-by-hand`, `basket-b-new-builder`, `basket-d-ai-answers` | Which search phrases find real questions? | `TREG_TOKEN` |
| `ladder-reddit-vs-x` | Which source gives more useful results per search? | `TREG_TOKEN` |
| `exemplar-jaccard-vs-embedding` | Which method finds the more similar past example? | 20 examples with embeddings |
| `brief-evidence-first` | Is an evidence-first brief better, judged blind in both orders? | saved threads |
| `seo-brief-with-gsc` | Does Search Console data improve a page brief? | Search Console rows |
| `ai-citation-share` | How often do ChatGPT answers cite contextfor.dev? | `TREG_TOKEN`; 10 of 53 questions a day; a baseline (below) |

Until those inputs exist, a run is recorded as "no data" with the reason. Expect most label-based ones to say that in week 1.

Don't adopt a result from `exemplar-jaccard-vs-embedding` as it stands: the embeddings include the founder's written reason, which favours that side.

### When a result counts

- A single win means little. With about 600 runs in 30 days, some will win by luck.
- The report lists a **candidate** only when its last three results on different data all won, on three days within 28. At least four in five of the threads, posts or topics must be new each time. Any loss, critical regression or undecided result on new data starts the count again.
- So a label-based change needs about 80 to 90 labels, and a search-phrase change at least three days, because phrases rotate.
- Each rule is set so that a change with no real effect wins by luck about one time in five or less (our estimate, from a simple simulation). Three in a row is then about 1 in 100. Over a month that can still happen, which is why the next step exists.
- `ai-citation-share` and nine of the ten Aside routines measure something. They don't test a change, so they never become candidates.
- A candidate still needs the blind evaluation and lift gate in `lib/learning`, then Liam's approval. Nothing is promoted automatically.

## Turn it on

Use the staging branch. Never point staging at production data.

1. **Rehearse the migrations on a throwaway Neon branch.** In order: `0014`, `0015`, `0016`, `0017`, `0019`, `0020` in `drizzle/pending/`. `0010` is billing and isn't needed. `0018` (Search Console connections) is in `drizzle/` and applies with the normal migrations. `0021` to `0023` are for expert guidance, onboarding and Agent Auth. Then apply them to staging.
2. **Create a private env file** that git ignores, such as `.env.staging.local`, with:
   - `CLIENT_ZERO_WORKSPACE_ID`: the workspace UUID
   - `DATABASE_URL`: the staging branch, for the scripts below
   - `TREG_TOKEN`: optional; without it, search and citation runs record "no data"
   - `VANTAGE_EXPERIMENT_SCHEDULES=on`
3. **Add the 20 experiments:**

       node --env-file=.env.staging.local --import tsx scripts/experiments/seed.ts --dry-run
       node --env-file=.env.staging.local --import tsx scripts/experiments/seed.ts

   Running it again doesn't create duplicates.
4. **Set the citation baseline** after `ai-citation-share` has run for about eight days, using its latest share. Until then its result is always "inconclusive".

       node --env-file=.env.staging.local --import tsx scripts/experiments/seed.ts --citation-baseline 0.02

5. **Preview, then deploy.** Read the plan for changes you didn't expect.

       neon config plan --branch <staging-branch> --env .env.staging.local
       neon deploy --branch <staging-branch> --env .env.staging.local --no-env-pull

6. **Check the first day.** `neon triggers list --branch <staging-branch>` should show the seven schedules above as enabled. The first report should be there after 10:50 AEST the next day.

Leave `VANTAGE_LEARNING_SCHEDULES` **off** during Client Zero. It turns on `calibrate`, which writes new active gate thresholds every night without asking. That breaks the rule that nothing is promoted without approval.

## Turn it off

- **One schedule:** `neon triggers disable <trigger-id> --branch <staging-branch>`.
- **All of them:** disable each of the seven. Removing the flag and deploying again doesn't stop schedules that already exist, because Neon leaves triggers it no longer finds in `neon.ts` alone.
- **One provider:** set `VANTAGE_BUDGET_<PROVIDER>=0` and deploy again. For example, `VANTAGE_BUDGET_TREG_FREE=0`.
- **One experiment:** set its `status` to `paused` in the `experiments` table.

## Read the report

    node --env-file=.env.staging.local --import tsx scripts/experiments/report.ts --day 2027-01-04

Read it in this order:

1. **Missing routines and failures.** A quiet day usually means something is broken.
2. **Spend.** `stopped` means a provider reached its limit.
3. **Candidates.** Usually none. That's normal.

## Collect Aside results

Routine 3 does this at 10:00 and 16:00. To do it yourself:

    node --env-file=.env.staging.local --import tsx scripts/experiments/collect-routines.ts --dry-run
    node --env-file=.env.staging.local --import tsx scripts/experiments/collect-routines.ts

It only reads Aside's folder, and prints names, days and statuses, never content. Results from the last 48 hours are collected; use `--since-hours 168` after a week away. Running it twice is safe.

Routine 3 expects the settings in `.env.local`. Change its command if you use another file.

## Budget

Daily limits are in `lib/experiments/budget.ts` and can only be lowered. The runner reserves the cost before a call and refuses it if the limit would be passed. Every treg call goes out on the free route with a $0.01 cap. Model calls are tried once, with a length and time limit. Planned model spend is about $0.80 a day (estimate). Log each session in [research/budget.md](research/budget.md).

Clef 2 and Clairic-flash are not used by any experiment yet, so the Cloudflare gateway budget is untouched. Their adapters are in `lib/verification`, ready for a claim-check experiment.

## Known limits

- **The free Reddit and X searches aren't official access** and come with no platform consent ([CZ-09](research/client-zero-baseline.md)). They are for the personal test only. To run without them, set `VANTAGE_BUDGET_TREG_FREE=0`. That also stops the citation checks and competitor watch.
- Reddit search on the free route returned titles without post text ([CZ-04](research/client-zero-baseline.md)), so the search experiments judge titles.
- `ai-citation-share` covers ChatGPT only.
- X scoring in live scans goes through the Vercel AI Gateway, which has no limit here. The hourly guard logs it as `unknownProviderUsd`.
- Gateway costs are estimates until compared with the Neon bill.
- `gscopportunities` has nothing to read until the Search Console branch is merged.

## OpenCode daily loop

Four commands in `.opencode/commands/`, each bound to a restricted agent in `.opencode/agents/`.

| Command | Argument | May change | Shell |
| --- | --- | --- | --- |
| `research-refresh` | one file in `docs/research/` | that file and `docs/research/budget.md` (the agent can write anywhere in `docs/research/`); up to 50 Firecrawl credits and 20 Exa searches ($0.14). Needs Exa's MCP server in OpenCode; without it, Firecrawl searches. treg's MCP is not allowed here, because its `call` tool can also post | none |
| `experiment-review` | `YYYY-MM-DD`, default yesterday | `notes/experiment-review-<day>.md`, `notes/experiments-<day>.json` | the report script only |
| `plan-diff` | none | nothing | none |
| `defect-hunt` | a path or area | `test/defects/*.test.ts` | Vitest on those files |

### Run

Interactive: start `opencode` in the repo and type, for example, `/research-refresh docs/research/pricing.md`.

Headless:

    node scripts/opencode/run.mjs plan-diff
    node scripts/opencode/run.mjs research-refresh docs/research/pricing.md
    node scripts/opencode/run.mjs experiment-review 2027-01-02
    node scripts/opencode/run.mjs defect-hunt lib/experiments
    node scripts/opencode/run.mjs plan-diff --dry-run
    node scripts/opencode/run.mjs plan-diff --model provider/model

The runner stops after 20 minutes (exit 124; change with `OPENCODE_TIMEOUT_MS`) and otherwise returns OpenCode's exit code. It does not use `--auto`, so anything outside the agent's rules is refused. It expands the command file itself, because `opencode run "/name"` sends the slash text to the model unchanged (checked on 2.2.7).

A zero exit code means OpenCode finished, not that the work is right. Read the output and the diff.

`experiment-review` needs `DATABASE_URL` and `CLIENT_ZERO_WORKSPACE_ID` in the environment; the report script does not read `.env.local`. Load proposals yourself after reading them:

    node --env-file=.env.staging.local --import tsx scripts/experiments/seed.ts --file notes/experiments-<day>.json

### Limits to know

- `defect-hunt` runs tests the model wrote, with your user's permissions. The rules on reading, editing and shell do not apply inside a test. Run it only on code you trust, preferably in a separate worktree, and review the files.
- Running `defect-hunt` interactively: the test setup can migrate the test database. Start OpenCode with `opencode --standalone` and `TEST_DATABASE_URL` set to an empty string. The headless runner does this itself.
- Never commit `test/defects/`; those tests fail on purpose.
- Research and review send repository documents to the model provider. Choose a model whose data terms allow that; avoid free tiers.

### Windows Task Scheduler (not created for you)

1. Task Scheduler > Create Task. Under General, choose "Run only when user is logged on" so OpenCode finds your sign-in.
2. Triggers: Daily, at the time you want.
3. Actions: Start a program. Program: the full path from `(Get-Command node).Source`. Arguments: `scripts\opencode\run.mjs plan-diff`. Start in: the repo folder.
4. Settings: "Stop the task if it runs longer than 30 minutes"; "Do not start a new instance" if already running.
5. Check "Last Run Result": `0x0` is success, `0x7C` is a timeout.

Output goes to the console. To keep it, use program `cmd.exe` with arguments `/c node scripts\opencode\run.mjs plan-diff > notes\plan-diff.log 2>&1` (create `notes` first).
