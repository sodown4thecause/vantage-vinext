import type {
  AuthenticatedScanQueueMessage,
  ScanQueueMessage,
  ScanRequest,
  ScanResult,
} from "@/lib/agents/types";

/**
 * Authentication for the first-scan Queue. Queues itself proves the producer
 * says it (sender authentication) before any DO RPC, and verifies the payload
 * exactly once. The signing secret is a Liam-checkpoint env var, not a new
 * resource; until configured the handler retries rather than consuming.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SIGNATURE_LENGTH = 64;
const HEX_RE = /^[0-9a-f]{64}$/;
const PAYLOAD_PREFIX = "vantage-scan-queue-v1:";

/** Stable canonical JSON (sorted keys) for the signed payload. */
export function canonicalQueuePayload(message: ScanQueueMessage | AuthenticatedScanQueueMessage): string {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (isRecord(value)) {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([, item]) => item !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, item]) => [key, walk(item)]),
      );
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new Error("Cannot canonicalize a non-finite number.");
      return value;
    }
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    throw new Error("Queue payload must be JSON-compatible.");
  };
  return JSON.stringify(walk({ agentId: message.agentId, scan: message.scan }));
}

function hmacKey(secret: string): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

export async function signScanQueueMessage(
  message: ScanQueueMessage,
  secret: string,
): Promise<AuthenticatedScanQueueMessage> {
  const encoder = new TextEncoder();
  const data = encoder.encode(PAYLOAD_PREFIX + canonicalQueuePayload(message));
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), data);
  return { ...message, signature: bytesToHex(new Uint8Array(signature)) };
}

export async function verifyScanQueueMessage(
  message: AuthenticatedScanQueueMessage,
  secret: string,
): Promise<boolean> {
  try {
    if (!HEX_RE.test(message.signature)) return false;
    const unsigned: ScanQueueMessage = { agentId: message.agentId, scan: message.scan };
    const encoder = new TextEncoder();
    const data = encoder.encode(PAYLOAD_PREFIX + canonicalQueuePayload(unsigned));
    return await crypto.subtle.verify(
      "HMAC",
      await hmacKey(secret),
      hexToBytes(message.signature),
      data,
    );
  } catch {
    return false;
  }
}

function validateScan(scan: unknown, agentId: string): ScanRequest | undefined {
  if (!isRecord(scan)) return undefined;
  if (typeof scan.workspaceId !== "string" || !scan.workspaceId || scan.workspaceId.length > 256) return undefined;
  if (scan.workspaceId !== agentId) return undefined; // DO-name/workspace scoping
  if (typeof scan.operationId !== "string" || !scan.operationId || scan.operationId.length > 512) return undefined;
  if (!Array.isArray(scan.sources) || scan.sources.length === 0 || scan.sources.length > 100) return undefined;
  const seenSourceIds = new Set<string>();
  const sources: ScanRequest["sources"] = [];
  for (const source of scan.sources) {
    if (!isRecord(source)) return undefined;
    if (typeof source.collector !== "string" || !source.collector || source.collector.length > 128) return undefined;
    if (typeof source.sourceId !== "string" || !source.sourceId || source.sourceId.length > 128) return undefined;
    if (!isRecord(source.config)) return undefined;
    if (source.cursor !== undefined && source.cursor !== null && typeof source.cursor !== "string") return undefined;
    if (seenSourceIds.has(source.sourceId)) return undefined;
    seenSourceIds.add(source.sourceId);
    sources.push({
      collector: source.collector,
      sourceId: source.sourceId,
      config: source.config,
      ...(source.cursor !== undefined ? { cursor: source.cursor } : {}),
    });
  }
  return { workspaceId: scan.workspaceId, operationId: scan.operationId, sources };
}

function parseScanQueueMessage(body: unknown): AuthenticatedScanQueueMessage | undefined {
  if (!isRecord(body)) return undefined;
  const { agentId, scan, signature } = body;
  if (typeof agentId !== "string" || !agentId || agentId.length > 256) return undefined;
  if (typeof signature !== "string" || !HEX_RE.test(signature) || signature.length !== SIGNATURE_LENGTH) return undefined;
  const scanRequest = validateScan(scan, agentId);
  if (!scanRequest) return undefined;
  return { agentId, scan: scanRequest, signature };
}

/**
 * Authenticate + validate an envelope from a Queue message. `undefined` marks
 * a permanently invalid/poison message that must never be retried.
 */
export async function loadScanQueueMessage(
  body: unknown,
  secret: string,
): Promise<AuthenticatedScanQueueMessage | undefined> {
  const message = parseScanQueueMessage(body);
  if (!message) return undefined;
  if (!(await verifyScanQueueMessage(message, secret))) return undefined;
  return message;
}

/** The consumer's DO namespace. Real binding is a Liam checkpoint. */
export type ScanQueueCollectorStub = {
  runScan(scan: ScanRequest): Promise<ScanResult>;
};

export type ScanQueueWorkerEnv = {
  GTM_COLLECTOR?: {
    idFromName(name: string): DurableObjectId;
    get(id: DurableObjectId): ScanQueueCollectorStub;
  };
  /** Secret eventually provisioned by Liam; no default value. */
  VANTAGE_QUEUE_SHARED_SECRET?: string;
};

export type QueueMessageLike<Body> = {
  id: string;
  body: Body;
  ack(): void;
  retry(): void;
};

/**
 * Worker `queue()` implementation. Durable Objects cannot be direct queue
 * consumers: the Worker authenticates, validates and forwards by RPC. Keep
 * module pure so queue retry/ack semantics are unit-testable without a pool.
 */
export async function consumeScanQueue(
  batch: readonly QueueMessageLike<unknown>[],
  env: ScanQueueWorkerEnv,
): Promise<void> {
  for (const message of batch) {
    const secret = env.VANTAGE_QUEUE_SHARED_SECRET;
    const namespace = env.GTM_COLLECTOR;
    if (!secret || !namespace) {
      // Missing checkpoint state is a configuration error, not a poison message.
      console.error({
        message: "Scan queue configuration missing",
        binding: Boolean(namespace),
        secretOrFailure: Boolean(secret),
      });
      message.retry();
      continue;
    }

    const envelope = await loadScanQueueMessage(message.body, secret);
    if (!envelope) {
      // Signature/shape failures are permanent; retrying cannot make them pass.
      console.error({ message: "Unauthenticated scan queue message", messageId: message.id });
      message.ack();
      continue;
    }

    try {
      const collector = namespace.get(namespace.idFromName(envelope.agentId));
      const result = await collector.runScan(envelope.scan);
      // Partial scans are still complete, idempotent results; retrying here
      // would only replay the same store result.
      message.ack();
      console.log({
        message: "Scan queue message consumed",
        operationId: result.operationId,
        partial: result.partial,
      });
    } catch (error) {
      console.error({
        message: "Scan queue RPC failed",
        operationId: envelope.scan.operationId,
        error: error instanceof Error ? error.message : String(error),
      });
      message.retry();
    }
  }
}

/** Proper Worker entrypoint object; wiring into cloudflare config is inert. */
const scanQueueWorker = {
  async queue(
    batch: { messages: readonly QueueMessageLike<unknown>[] },
    env: ScanQueueWorkerEnv,
  ): Promise<void> {
    await consumeScanQueue(batch.messages, env);
  },
};

export default scanQueueWorker;
