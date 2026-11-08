import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import scanQueueWorker, {
  consumeScanQueue,
  loadScanQueueMessage,
  signScanQueueMessage,
  verifyScanQueueMessage,
  type QueueMessageLike,
  type ScanQueueWorkerEnv,
} from "@/lib/agents/queue-consumer";
import type { ScanQueueMessage, ScanResult } from "@/lib/agents/types";

const SECRET = "unit-test-shared-secret-not-a-real-credential";

function unsigned(): ScanQueueMessage {
  return {
    agentId: "ws-1",
    scan: {
      workspaceId: "ws-1",
      operationId: "queue-message-1",
      sources: [{
        collector: "firecrawl-forum-sweep",
        sourceId: "forums",
        config: { queries: ["dev tools"], limit: 2 },
      }],
    },
  };
}

function message(body: unknown, id = "message-1"): QueueMessageLike<unknown> {
  return { id, body, ack: vi.fn(), retry: vi.fn() };
}

function result(partial = false): ScanResult {
  return {
    operationId: "queue-message-1",
    collected: 0,
    scored: 0,
    skipped: 0,
    ranked: [],
    partial,
    failures: partial ? ["forums: approval pending"] : [],
    cursors: {},
    replayed: false,
  };
}

function env(runScan = vi.fn(async () => result())): ScanQueueWorkerEnv & {
  runScan: ReturnType<typeof vi.fn>;
  idFromName: ReturnType<typeof vi.fn>;
} {
  const id = { name: "ws-1" } as unknown as DurableObjectId;
  const idFromName = vi.fn(() => id);
  return {
    VANTAGE_QUEUE_SHARED_SECRET: SECRET,
    GTM_COLLECTOR: {
      idFromName,
      get: vi.fn(() => ({ runScan })),
    },
    runScan,
    idFromName,
  };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("authenticated Worker queue consumer", () => {
  it("signs canonical JSON and verifies independent of config key order", async () => {
    const signed = await signScanQueueMessage(unsigned(), SECRET);
    expect(signed.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifyScanQueueMessage(signed, SECRET)).toBe(true);

    const reordered = structuredClone(signed);
    reordered.scan.sources[0]!.config = { limit: 2, queries: ["dev tools"] };
    expect(await verifyScanQueueMessage(reordered, SECRET)).toBe(true);
    expect(await verifyScanQueueMessage(signed, "wrong-secret")).toBe(false);
  });

  it("rejects payload tampering and cross-workspace DO routing", async () => {
    const signed = await signScanQueueMessage(unsigned(), SECRET);
    const tampered = structuredClone(signed);
    tampered.scan.operationId = "attacker-selected-operation";
    expect(await loadScanQueueMessage(tampered, SECRET)).toBeUndefined();

    const crossWorkspace = await signScanQueueMessage(unsigned(), SECRET);
    crossWorkspace.agentId = "ws-2";
    expect(await loadScanQueueMessage(crossWorkspace, SECRET)).toBeUndefined();
  });

  it("authenticates then calls the named collector DO and acks", async () => {
    const e = env();
    const inbound = message(await signScanQueueMessage(unsigned(), SECRET));
    await consumeScanQueue([inbound], e);
    expect(e.idFromName).toHaveBeenCalledWith("ws-1");
    expect(e.runScan).toHaveBeenCalledWith(unsigned().scan);
    expect(inbound.ack).toHaveBeenCalledTimes(1);
    expect(inbound.retry).not.toHaveBeenCalled();
  });

  it("acks partial scans because durable replay, not a Queue retry, owns their result", async () => {
    const e = env(vi.fn(async () => result(true)));
    const inbound = message(await signScanQueueMessage(unsigned(), SECRET));
    await consumeScanQueue([inbound], e);
    expect(inbound.ack).toHaveBeenCalledTimes(1);
    expect(inbound.retry).not.toHaveBeenCalled();
  });

  it("acks poison/tampered messages instead of retrying them", async () => {
    const e = env();
    const malformed = message({ agentId: "ws-1", scan: null, signature: "bad" });
    const tamperedBody = await signScanQueueMessage(unsigned(), SECRET);
    tamperedBody.scan.sources[0]!.config.limit = 1000;
    const tampered = message(tamperedBody, "message-2");
    await consumeScanQueue([malformed, tampered], e);
    expect(malformed.ack).toHaveBeenCalledTimes(1);
    expect(tampered.ack).toHaveBeenCalledTimes(1);
    expect(malformed.retry).not.toHaveBeenCalled();
    expect(tampered.retry).not.toHaveBeenCalled();
    expect(e.runScan).not.toHaveBeenCalled();
  });

  it("retries a transient DO RPC failure and preserves the signed operationId", async () => {
    const runScan = vi.fn()
      .mockRejectedValueOnce(new Error("temporary DO overload"))
      .mockResolvedValueOnce(result());
    const e = env(runScan);
    const inbound = message(await signScanQueueMessage(unsigned(), SECRET));
    await consumeScanQueue([inbound], e);
    expect(inbound.retry).toHaveBeenCalledTimes(1);
    expect(inbound.ack).not.toHaveBeenCalled();

    await consumeScanQueue([inbound], e);
    expect(inbound.ack).toHaveBeenCalledTimes(1);
    expect(runScan.mock.calls.map(call => call[0].operationId))
      .toEqual(["queue-message-1", "queue-message-1"]);
  });

  it("keeps unconfigured integration inert by retrying without invoking any DO", async () => {
    const signed = await signScanQueueMessage(unsigned(), SECRET);
    const noSecret = message(signed);
    await consumeScanQueue([noSecret], { GTM_COLLECTOR: env().GTM_COLLECTOR });
    expect(noSecret.retry).toHaveBeenCalledTimes(1);
    expect(noSecret.ack).not.toHaveBeenCalled();

    const noBinding = message(signed);
    await consumeScanQueue([noBinding], { VANTAGE_QUEUE_SHARED_SECRET: SECRET });
    expect(noBinding.retry).toHaveBeenCalledTimes(1);
    expect(noBinding.ack).not.toHaveBeenCalled();
  });

  it("exposes the queue handler on the Worker entrypoint, not a Durable Object", async () => {
    const e = env();
    const inbound = message(await signScanQueueMessage(unsigned(), SECRET));
    await scanQueueWorker.queue({ messages: [inbound] }, e);
    expect(e.runScan).toHaveBeenCalledTimes(1);
    expect(inbound.ack).toHaveBeenCalledTimes(1);
  });
});
