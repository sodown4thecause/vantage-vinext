/**
 * Scoped opt-in client for the optional post-value workspace save. It is inert
 * until `saveWorkspace` is called explicitly (with consent), and it fails closed
 * on 401/403/network errors so an expired or wrong-workspace session never
 * persists anything.
 */
export type WorkspaceSaveError =
  | "no-consent"
  | "unauthorized"
  | "forbidden"
  | "network-error"
  | "server-error";

export type WorkspaceSaveResult =
  | { ok: true; status: number }
  | { ok: false; error: WorkspaceSaveError; status?: number };

export interface WorkspaceSaveRequest {
  workspaceId: string;
  accessToken: string;
  /** Explicit, separate consent — required before any network call. */
  consent: boolean;
  payload: unknown;
}

export interface WorkspaceClientOptions {
  origin: string;
  /** Injectable fetch for tests; defaults to globalThis.fetch. */
  fetchImpl?: typeof fetch;
}

const SAVE_PATH = "/api/workspace/save";

export class WorkspaceClient {
  private readonly origin: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: WorkspaceClientOptions) {
    this.origin = options.origin.replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async saveWorkspace(req: WorkspaceSaveRequest): Promise<WorkspaceSaveResult> {
    if (!req.consent) {
      return { ok: false, error: "no-consent" };
    }

    let res: Response;
    try {
      res = await this.fetchImpl(`${this.origin}${SAVE_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${req.accessToken}`,
          "x-workspace-id": req.workspaceId,
        },
        body: JSON.stringify(req.payload),
      });
    } catch {
      return { ok: false, error: "network-error" };
    }

    if (res.status === 401) return { ok: false, error: "unauthorized", status: 401 };
    if (res.status === 403) return { ok: false, error: "forbidden", status: 403 };
    if (res.ok) return { ok: true, status: res.status };
    return { ok: false, error: "server-error", status: res.status };
  }
}
