/**
 * Types for the exported preflight checks in staging-target-preflight.mjs.
 * The script is plain JavaScript run via tsx; the test suite imports these
 * exports, so tsc needs a declaration (allowJs is false).
 */

export const REFUSAL_PREFIX: string;

export function requireExplicitStagingTarget(
  env?: Record<string, string | undefined>,
): "staging";

export function requireApprovalMarker(
  env?: Record<string, string | undefined>,
): string;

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
  },
  expected: { worker: string; queue: string; dlq: string },
): void;

export function assertStagingUrlVars(
  env?: Record<string, string | undefined>,
  workerName?: string,
): void;

export function parseDeployArgs(argv: string[]): {
  preflightOnly: boolean;
  secretsFile?: string;
};

export function main(argv?: string[]): Promise<void>;

export function spawnPlan(
  command: string[],
  platform?: string,
): { file: string; args: string[]; shell: boolean };
