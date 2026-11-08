import { DurableObject } from "cloudflare:workers";
import type { JsonValue } from "@earendil-works/chord/delta";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, type ConversationView, type Registry } from "@earendil-works/pi-durable";
import { PiHarness, type PiHarnessOptions, type PiSessionId } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";
import { createAI, type AI } from "agents/models/pi-ai";
import {
  ensureAgentTables,
  SqliteApprovalStore,
  SqliteConversationStore,
  SqliteRunStore,
} from "@/lib/agents/store";

/**
 * Feature-agent base class (Slice 7): a plain Durable Object running its turn
 * loop on Pi Durable via `PiHarness` (Agents SDK 0.33.0 / Pi 1.5.0, pinned;
 * roll-forward only — ADR Section 2). Pi owns `pi_` transcript/inbox/task
 * tables and crash/eviction recovery; the Lifecycle alarm wakes sleeping or
 * interrupted work. Our own `vantage_` tables hold ranked conversations, run
 * records with durable milestones, and approval records.
 *
 * Model boundary (rule-2 checkpoint): if the env carries an `AI` binding AND
 * a `VANTAGE_PI_MODEL` id, sessions default to that Workers AI model through
 * `createAI` from `agents/models/pi-ai`. Without both, sessions open with no
 * default model and stay inert until `session.setModel()` — the wiring choice
 * is held for Liam, not silently guessed. The AI SDK `createAI` fallback
 * (`agents/models/ai-sdk`) is a separate entry point and is not wired here.
 *
 * Approvals: Pi Durable has none. Spend/send tools must be registered
 * `replay: "unsafe"` and gated through `createDurableApprovalGate`
 * (lib/agents/approvals.ts) before any side effect; read-only tools may be
 * `replay: "safe"`.
 */

/** Structural env: real bindings land only after Liam's checkpoint. */
export type FeatureAgentEnv = {
  AI?: Ai;
  /** Workers AI model id, e.g. `@cf/zai-org/glm-5.3-flash`. Optional, rule-2 held. */
  VANTAGE_PI_MODEL?: string;
  /** Adapter secrets/config already used by Slice 10 collectors. */
  FIRECRAWL_API_KEY?: string;
  FIRECRAWL_CREDIT_USD?: string;
  [key: string]: unknown;
};

export abstract class FeatureAgent<Env extends FeatureAgentEnv = FeatureAgentEnv> extends DurableObject<Env> {
  /** Registry/roster class name, e.g. `GtmCollectorAgent`. */
  abstract readonly agentName: string;

  protected readonly conversations: SqliteConversationStore;
  protected readonly runs: SqliteRunStore;
  protected readonly approvals: SqliteApprovalStore;
  protected readonly harness: PiHarness;
  protected readonly lifecycle: Lifecycle;

  private readonly ai: AI | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ensureAgentTables(ctx.storage.sql);
    this.conversations = new SqliteConversationStore(ctx.storage.sql);
    this.runs = new SqliteRunStore(ctx.storage.sql);
    this.approvals = new SqliteApprovalStore(ctx.storage.sql);
    this.ai = env.AI ? createAI({ binding: env.AI }) : undefined;
    this.harness = new PiHarness(this.harnessOptions());
    this.lifecycle = Lifecycle.install(this).use(this.harness);
  }

  /** Install this agent's Pi tools + system-prompt sections. */
  protected abstract registerExtensions(registry: Registry): void;

  protected harnessOptions(): PiHarnessOptions {
    const modelId = this.env.VANTAGE_PI_MODEL;
    return {
      harness: ({ storage, context, onWake }) => {
        const registry = createRegistry();
        this.registerExtensions(registry);
        const models = createModels();
        if (this.ai) models.setProvider(this.ai.provider);
        return Harness.open(
          storage,
          {
            models,
            registry,
            onWake,
            settings: {
              // Queued inputs behind a failed run are withdrawn, not silently
              // replayed: our run registry owns retry decisions.
              afterFailedRun: "withdraw",
            },
          },
          context,
        );
      },
      ...(this.ai && modelId
        ? { defaults: { model: this.ai(modelId as Parameters<AI>[0]), maxTurns: 12 } }
        : {}),
    };
  }

  /**
   * Durable submit with an idempotent operation id (inbound event id, queue
   * message id, or deterministic scheduler key). `entry.kind` labels input
   * our code generated rather than the user typing it.
   */
  protected async submitOperation(
    input: string,
    operationId: string,
    options: { session?: PiSessionId; kind?: string; data?: JsonValue } = {},
  ) {
    return this.harness.submit(input, {
      operationId,
      ...(options.session ? { session: options.session } : {}),
      entry: { kind: options.kind ?? "app.operation", ...(options.data ? { data: options.data } : {}) },
    });
  }

  /** Await a submitted operation; aborting the signal stops the wait, not the work. */
  protected async waitOperation(operationId: string, signal?: AbortSignal) {
    return this.harness.wait(operationId, signal ? { signal } : {});
  }

  /**
   * WebSocket session streaming (ADR Section 2): the client receives the
   * current `ConversationView` once, then chord delta ops it applies with
   * `applyImmutable()` from `@earendil-works/chord/delta` (see
   * lib/agents/session-view.ts). Non-hibernating prototype: a reconnect
   * reopens the watch and re-sends the first value; hibernation + resume
   * windows land with the console slice.
   */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/session" && request.method === "GET") {
      const watch = await this.harness.session().watch();
      const value = watch.value;
      await watch.stop();
      return Response.json(value);
    }
    if (url.pathname === "/session/watch") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }
      const pair = new WebSocketPair();
      const server = pair[1];
      server.accept();
      const watch = await this.harness.session().watch();
      server.send(JSON.stringify({ type: "value", value: watch.value }));
      watch.start(async call => {
        try {
          if (call.kind === "value") {
            // Each change ships its chord delta ops; the client folds them
            // into its copy of the view with applyImmutable().
            server.send(JSON.stringify({ type: "ops", ops: call.ops }));
          } else {
            console.error("Session watch failed", call.error);
            server.send(JSON.stringify({ type: "failed", error: String(call.error) }));
          }
        } catch {
          await watch.stop();
        }
      });
      server.addEventListener("close", () => void watch.stop());
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    return new Response("Not found", { status: 404 });
  }
}

/** Re-exported so DO subclasses and RPC clients share one view type. */
export type { ConversationView };
