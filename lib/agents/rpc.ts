import type {
  RankedConversation,
  ScanRequest,
  ScanResult,
  ScoreBatchResult,
} from "@/lib/agents/types";
import type { ScoreBatchContext } from "@/lib/agents/score-batch";
import type { CollectedConversation } from "@/lib/collectors/types";
import type { ProductProfile } from "@/lib/scoring/five-signals";

/**
 * Structural RPC contracts between the collector and scorer Durable Objects.
 * Slack follows the rule-2 binding list: `FIVE_SIGNAL_SCORER` is already on
 * the roster checkpoint, so handoffs need no new resource types.
 */
export type RankedScorerStub = {
  scoreBatch(
    conversations: CollectedConversation[],
    profile: ProductProfile,
    operationId: string,
    context?: Omit<ScoreBatchContext, "operationId">,
  ): Promise<ScoreBatchResult>;
  listRanked(limit?: number | null): Promise<RankedConversation[]>;
};

export type RankedScorerNamespace = {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): RankedScorerStub;
};

/** Collector DO input expected when GTM roles ask the collector queue to start. */
export type CollectorScanHarness = {
  runScan(scan: ScanRequest): Promise<ScanResult>;
};
