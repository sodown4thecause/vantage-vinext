# Evidence

Every workspace has one evidence store, shared by the four lanes. Retrieval is
hybrid — lexical (`tsvector`) and vector (`pgvector`) candidates fused with
reciprocal rank fusion, then reranked by Workers AI — and always scoped to the
token's workspace.

## Rules

- **Cite what came back.** Quote returned passages and keep their ids; never
  paraphrase a fact into existence.
- **A refusal is an answer.** `search_evidence` sets `refused: true` with a
  reason when nothing is relevant. Report that instead of searching again with
  a broader query until something sticks.
- **One workspace only.** No tool accepts a workspace id; responses never
  include another workspace's rows.
- **Drafts carry citations.** `draft_reply` is grounded in the evidence it
  returns; a draft without citations is invalid.

## Shapes

- `search_evidence` → `{ passages, refused, reason }`; each passage carries the
  text and its source ids.
- `draft_reply` → `{ text, citations }`; nothing is saved or sent.
