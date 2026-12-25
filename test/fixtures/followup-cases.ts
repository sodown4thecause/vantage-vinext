/** Shared regex classification fixtures for the follow-up watcher and outcome labeller tests. */
export const FOLLOWUP_CLASSIFY_CASES: Array<{
  body: string;
  op: boolean;
  expected: "op_confirmed_fix" | "thank_you" | "direct_question" | "technical_correction" | null;
}> = [
  { body: "That fixed it, thank you!", op: true, expected: "op_confirmed_fix" },
  { body: "Works for me now.", op: true, expected: "op_confirmed_fix" },
  { body: "Can confirm, works on Ubuntu 24.04.", op: true, expected: "op_confirmed_fix" },
  { body: "The issue is resolved now.", op: true, expected: "op_confirmed_fix" },
  { body: "Thank you so much!", op: true, expected: "thank_you" },
  { body: "Thanks, this helped me too.", op: false, expected: "thank_you" },
  { body: "Does this work with Node 18?", op: false, expected: "direct_question" },
  { body: "Could you share the config? Thanks in advance!", op: true, expected: "direct_question" },
  { body: "That's wrong: the limit is 100, not 1000.", op: false, expected: "technical_correction" },
  { body: "This is outdated — the API changed in v2.", op: false, expected: "technical_correction" },
  { body: "I disagree, the default timeout is 30s.", op: false, expected: "technical_correction" },
  { body: "Thanks, but it still doesn't work on macOS.", op: true, expected: "technical_correction" },
  { body: "It works, but the import still fails on Windows.", op: true, expected: "technical_correction" },
  { body: "It doesn't work.", op: true, expected: "technical_correction" },
  { body: "Works like a charm!", op: false, expected: null },
  { body: "+1, same here on Ubuntu.", op: false, expected: null },
  { body: "Use `cond ? a : b` instead.", op: false, expected: null },
];
