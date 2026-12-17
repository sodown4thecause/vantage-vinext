export type AssertionResult = {
  pass: boolean;
  score: number;
  reason: string;
};

export function evaluateAssertion(
  output: unknown,
  context?: { vars?: Record<string, unknown> },
): AssertionResult;

export default function assertion(
  output: unknown,
  context?: { vars?: Record<string, unknown> },
): AssertionResult;
