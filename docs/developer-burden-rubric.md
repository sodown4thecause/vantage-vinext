# Developer burden rubric (Vantage private adaptation)

`lib/verification/developer-burden.ts` is a private diagnostic rubric adapted
from five v10 codes in a published supplementary material. It is **diagnostic
only**: it is not the study's annotations and not a measure or detector of
actual AI authorship. Do not use it to label authors, posts or communities.

## Purpose

Private diagnostic adaptation for Vantage, not the study annotations or a
measure of actual authorship.

## Attribution and licence

- **Authors:** Baltes, Sebastian; Cheong, Marc; Treude, Christoph
- **Title:** "An Endless Stream of AI Slop": How Developers Discuss the Burden
  of AI-Assisted Software Development (Supplementary Material)
- **Source:** <https://doi.org/10.5281/zenodo.20633643>
- **Licence:** [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- **Changes:** Selected five v10 codes and adapted the questions for
  technical-reply review; no posts, examples or labels included.

## Dimensions (one only per assessment)

| `sourceCode` | `adaptedCheck` |
| --- | --- |
| `producer-comprehension-gap` | Can the recipient evaluate why the proposed change would work? |
| `trust-erosion-in-collaboration` | Would the evidence make independent review harder or less reliable? |
| `reviewer-burden` | Does this push avoidable verification work onto the reader? |
| `developer-accountability` | Are scope, risk and uncertainty owned explicitly? |
| `knowledge-ecosystem-degradation` | Does the advice repeat stale or unsupported information? |

## Assessment rule

Choose one relevant dimension with short supporting evidence, none, or unknown.
Do not add up these checks as if all have the same polarity or infer AI
authorship.

## Usage rules

- **Diagnostic only, never an authorship detector.** No output field infers or
  reports AI authorship; do not derive one from the dimension or confidence.
- **One choice:** return one of the five dimensions, `none`, or `unknown`. Never
  sum, score or rank dimensions together: the adapted checks do not share one
  polarity.
- **Grounded evidence:** any supporting evidence must come from the supplied
  draft or a supplied citation, bounded to 300 characters. Do not invent
  evidence or quotes.
- **Bounded input:** drafts are trimmed and bounded to 20,000 characters;
  evidence is optional, trimmed and bounded to 300 characters. Empty drafts are
  rejected.
- **Model seam:** `assessDeveloperBurden({ draft, evidence?, decide?, modelId? })`
  makes one `decideQuestions` choice call with all seven criteria. Tests inject
  `decide` and never make live model calls. Refusals, missing answers, invalid
  choices and provider failures return the fixed safe error
  `Developer burden assessment failed; no dimension was produced.` without
  echoing provider bodies.
- **Version:** outputs carry `rubricVersion` (`developer-burden/v10-adapted-1.0.0`)
  together with the five-code metadata above.
