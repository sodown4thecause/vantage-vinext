import { memoryBackend } from "@/lib/workspace/access";

import {
  createMemoryApprovalsService,
  unavailableApprovalsService,
} from "./memory-service";
import type { ApprovalsService } from "./types";

export type { ApprovalsService } from "./types";

export function getApprovalsService(): ApprovalsService {
  return memoryBackend()
    ? createMemoryApprovalsService()
    : unavailableApprovalsService();
}
