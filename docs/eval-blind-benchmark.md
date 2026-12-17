# Blind reply benchmark (#143)

Offline Node-only tooling for the 36-thread blind reply pack. The Worker does
not import this module, and the repository never holds the raw corpus, private
scorer keys or reviewer files.

## Commands

All paths for the corpus, provenance split, public pack, restricted key and
predictions must stay **outside the repository**; the CLIs refuse repository
paths. Use synthetic fixtures in tests and a private dataset directory for real
data.

```bash
pnpm eval:blind:audit --corpus /private/blind-reply-corpus.json \
  --provenance /private/blind-reply-provenance.json

# Pack one split. Defaults: holdout, seed 42, fresh random secret.
pnpm eval:blind:pack --corpus /private/blind-reply-corpus.json \
  --provenance /private/blind-reply-provenance.json \
  --split holdout --seed 42 \
  --out /private/pack.json --key-out /private/scorer-key.json

pnpm eval:blind:score --pack /private/pack.json \
  --key /private/scorer-key.json --predictions /private/predictions.json
```

`audit` prints aggregate counts only (no IDs, text, URLs, handles or notes).
`pack` writes the blinded pack (`pack.json`) and a separate restricted scorer
key (`key.json`, mode `0600`) containing the reversible opaque-ID mapping and
answer keys. `score` reports aggregate metrics and baselines as JSON.

## Validation

The offline validator checks:

- unique thread IDs and unique canonical thread permalinks (X/Twitter and
  Reddit mirror aliases, tracking parameters, trailing slashes and fragments
  are canonicalized);
- candidate correspondence for best/worst/alternate winners, tie alternates
  (ties need at least one alternate; non-ties must not have any), skip reasons,
  and HN research-only labels;
- split membership: train/holdout are disjoint, cover every thread, and have
  no cross-split parent relation, canonical permalink or normalized content
  collision.

## Blinding and leakage

Separate HMAC domains derive opaque thread IDs, opaque candidate IDs, root
order and candidate order from the pack seed and a fresh secret (independent
of array input order). The public pack contains only opaque IDs, platform,
community, title/body (permitted source text, treated as untrusted data) and
candidate text. Original IDs, labels, answer keys, engagement metrics,
metadata URLs, handles, notes and archetypes are stripped and checked by
`assertPackIsBlind`. The reversible mapping and answers exist only in the
restricted scorer key. Predictions and score reports never echo source text or
original IDs.

## Scoring and baselines

Every ratio is `{ numerator, denominator, value }`; a zero denominator yields
`value: null` (undefined is not zero). The report includes overall metrics,
slices (non-HN, HN, surface-eligible, non-HN skip, traps, near-ties, ties,
alternate winners) and per-platform metrics for:

- gate decision accuracy, surface precision/recall, non-HN skip recall, HN
  policy;
- reply selection (primary or tie alternate winner; tie predictions count for
  actual ties), tie handling, trap decisions, near-tie and alternate-winner
  reply selection.

Built-in baselines are generated from the public pack alone: candidate position
(first/last), longest/shortest answer, and skip-HN-only (skip HN, surface every
non-HN thread). The 36 old cases are regression data, not independent proof;
labels remain agent judgments until the #144 human review workflow replaces
them.
