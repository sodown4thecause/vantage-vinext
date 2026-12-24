/**
 * Types for the exported preflight checks in staging-target-preflight.mjs.
 * The script is plain JavaScript run via tsx; the test suite imports these
 * exports, so tsc needs a declaration (allowJs is false).
 */

export const REFUSAL_PREFIX: string;

export function requireExplicitStagingTarget(
  env?: Record<string, string | undefined>,
): "staging";

export function canonicalJson(value: unknown): string;

export function computeApprovalToken(
  headSha: string,
  evaluatedConfig: unknown,
): string;

export function requireApprovalMarker(
  env: Record<string, string | undefined> | undefined,
  expectedToken: string,
): string;

export function readGitState(root?: string): {
  headSha: string;
  dirty: boolean;
};

export function expectedStagingQueueTrigger(expected: {
  queue: string;
  dlq: string;
}): {
  type: "queue";
  name: string;
  maxBatchSize: number;
  maxRetries: number;
  maxConcurrency: number;
  deadLetterQueue: string;
};

export function assertStagingWorkerShape(
  worker: {
    name?: string;
    entrypoint?: string;
    triggers?: Array<{
      type: string;
      name?: string;
      deadLetterQueue?: string;
      [key: string]: unknown;
    }>;
    env?: Record<string, unknown>;
    exports?: Record<string, unknown>;
    [key: string]: unknown;
  },
  expected: { worker: string; queue: string; dlq: string },
): void;

export function parseSecretsContent(
  content: string,
  label?: string,
): Record<string, string>;

export function loadSecretsFile(filePath: string): Record<string, string>;

export function assertRequiredSecretKeys(
  secrets: Record<string, string>,
): string[];

export function assertNoSecretEnvConflicts(
  secrets: Record<string, string>,
  env?: Record<string, string | undefined>,
): void;

export function assertStagingUrlVars(
  env?: Record<string, string | undefined>,
  workerName?: string,
): void;

export function parseDeployArgs(argv: string[]): {
  preflightOnly: boolean;
  secretsFile: string | undefined;
};

export function formatResourceDelta(
  worker: Record<string, unknown>,
  args?: { secretsFile?: string },
  secrets?: Record<string, string>,
): string;

export function main(argv?: string[]): Promise<void>;

export function spawnPlan(
  command: string[],
  platform?: string,
): { file: string; args: string[]; shell: boolean };
