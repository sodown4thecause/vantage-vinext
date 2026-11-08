import type {
  ApprovalRecord,
  RankedConversation,
  RunMilestone,
  RunRecord,
  ScanResult,
  ScanSourceCheckpoint,
} from "@/lib/agents/types";
import { SCORER_VERSION } from "@/lib/scoring/five-signals";

/** Structural subset of DO SqlStorage (`exec` returning a cursor). */
export type SqlExecutor = {
  exec(query: string, ...bindings: unknown[]): { toArray(): unknown[] };
};

export interface ConversationStore {
  upsertRanked(ranked: RankedConversation): void;
  getRanked(url: string): RankedConversation | undefined;
  rankedUrls(scorerVersion?: string): Set<string>;
  /** `null` means no limit; omitted retains the interactive default of 50. */
  listRanked(limit?: number | null): RankedConversation[];
}

export interface RunStore {
  getRun(operationId: string): RunRecord | undefined;
  beginRun(run: RunRecord): void;
  resumeRun(operationId: string): void;
  addMilestone(operationId: string, milestone: RunMilestone): void;
  saveScanCheckpoint(operationId: string, checkpoint: ScanSourceCheckpoint): void;
  saveScanResult(operationId: string, result: ScanResult): void;
  finishRun(operationId: string, status: "done" | "failed", finishedAt: string, error?: string): void;
}

export interface SourceCursorStore {
  /** Undefined means no durable cursor has been written; null is a real cursor value. */
  getCursor(workspaceId: string, sourceId: string): string | null | undefined;
  putCursor(workspaceId: string, sourceId: string, cursor: string | null, updatedAt: string): void;
}

export interface ApprovalStore {
  getApproval(id: string): ApprovalRecord | undefined;
  putApproval(record: ApprovalRecord): void;
  listApprovals(): ApprovalRecord[];
}

/* ------------------------------ In-memory ------------------------------ */

export class InMemoryConversationStore implements ConversationStore {
  private readonly rows = new Map<string, RankedConversation>();

  upsertRanked(ranked: RankedConversation): void {
    this.rows.set(ranked.conversation.url, structuredClone(ranked));
  }

  getRanked(url: string): RankedConversation | undefined {
    const row = this.rows.get(url);
    return row ? structuredClone(row) : undefined;
  }

  rankedUrls(scorerVersion: string = SCORER_VERSION): Set<string> {
    const urls = new Set<string>();
    for (const row of this.rows.values()) {
      if (row.score.scorerVersion === scorerVersion) urls.add(row.conversation.url);
    }
    return urls;
  }

  listRanked(limit: number | null = 50): RankedConversation[] {
    const rows = [...this.rows.values()].sort((a, b) => b.score.overall - a.score.overall);
    return structuredClone(limit === null ? rows : rows.slice(0, limit));
  }
}

export class InMemoryRunStore implements RunStore {
  private readonly runs = new Map<string, RunRecord>();

  getRun(operationId: string): RunRecord | undefined {
    const run = this.runs.get(operationId);
    return run ? structuredClone(run) : undefined;
  }

  beginRun(run: RunRecord): void {
    this.runs.set(run.operationId, structuredClone(run));
  }

  resumeRun(operationId: string): void {
    const run = this.required(operationId);
    run.status = "running";
    delete run.finishedAt;
    delete run.error;
  }

  addMilestone(operationId: string, milestone: RunMilestone): void {
    const run = this.required(operationId);
    if (run.milestones.some(item => item.key === milestone.key)) return;
    run.milestones.push(structuredClone(milestone));
  }

  saveScanCheckpoint(operationId: string, checkpoint: ScanSourceCheckpoint): void {
    const run = this.required(operationId);
    (run.checkpoints ??= {})[checkpoint.sourceId] = structuredClone(checkpoint);
  }

  saveScanResult(operationId: string, result: ScanResult): void {
    this.required(operationId).result = structuredClone(result);
  }

  finishRun(operationId: string, status: "done" | "failed", finishedAt: string, error?: string): void {
    const run = this.required(operationId);
    run.status = status;
    run.finishedAt = finishedAt;
    if (error === undefined) delete run.error;
    else run.error = error;
  }

  private required(operationId: string): RunRecord {
    const run = this.runs.get(operationId);
    if (!run) throw new Error(`Unknown run: ${operationId}`);
    return run;
  }
}

export class InMemorySourceCursorStore implements SourceCursorStore {
  private readonly cursors = new Map<string, string | null>();

  getCursor(workspaceId: string, sourceId: string): string | null | undefined {
    return this.cursors.get(this.key(workspaceId, sourceId));
  }

  putCursor(workspaceId: string, sourceId: string, cursor: string | null): void {
    this.cursors.set(this.key(workspaceId, sourceId), cursor);
  }

  private key(workspaceId: string, sourceId: string): string {
    return JSON.stringify([workspaceId, sourceId]);
  }
}

export class InMemoryApprovalStore implements ApprovalStore {
  private readonly approvals = new Map<string, ApprovalRecord>();

  getApproval(id: string): ApprovalRecord | undefined {
    const record = this.approvals.get(id);
    return record ? structuredClone(record) : undefined;
  }

  putApproval(record: ApprovalRecord): void {
    this.approvals.set(record.id, structuredClone(record));
  }

  listApprovals(): ApprovalRecord[] {
    return structuredClone([...this.approvals.values()]);
  }
}

/* ------------------------------- SQLite -------------------------------- */

const CONVERSATION_DDL = `CREATE TABLE IF NOT EXISTS vantage_conversations (
  url TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL,
  scorer_version TEXT NOT NULL,
  overall REAL NOT NULL,
  draftable INTEGER NOT NULL,
  ranked_at TEXT NOT NULL,
  payload TEXT NOT NULL
)`;

const RUN_DDL = `CREATE TABLE IF NOT EXISTS vantage_runs (
  operation_id TEXT PRIMARY KEY,
  agent TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  error TEXT,
  milestones TEXT NOT NULL
)`;

const SCAN_STATE_DDL = `CREATE TABLE IF NOT EXISTS vantage_scan_run_state (
  operation_id TEXT PRIMARY KEY,
  request TEXT NOT NULL,
  checkpoints TEXT NOT NULL,
  result TEXT
)`;

const CURSOR_DDL = `CREATE TABLE IF NOT EXISTS vantage_source_cursors (
  workspace_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  cursor TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, source_id)
)`;

const APPROVAL_DDL = `CREATE TABLE IF NOT EXISTS vantage_approvals (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  payload TEXT NOT NULL
)`;

/** Create all `vantage_` tables. Safe to run on every DO construction. */
export function ensureAgentTables(sql: SqlExecutor): void {
  sql.exec(CONVERSATION_DDL);
  sql.exec(RUN_DDL);
  sql.exec(SCAN_STATE_DDL);
  sql.exec(CURSOR_DDL);
  sql.exec(APPROVAL_DDL);
}

type Row = Record<string, unknown>;

export class SqliteConversationStore implements ConversationStore {
  constructor(private readonly sql: SqlExecutor) {
    sql.exec(CONVERSATION_DDL);
  }

  upsertRanked(ranked: RankedConversation): void {
    this.sql.exec(
      `INSERT OR REPLACE INTO vantage_conversations
        (url, operation_id, scorer_version, overall, draftable, ranked_at, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ranked.conversation.url,
      ranked.operationId,
      ranked.score.scorerVersion,
      ranked.score.overall,
      ranked.score.draftable ? 1 : 0,
      ranked.rankedAt,
      JSON.stringify(ranked),
    );
  }

  getRanked(url: string): RankedConversation | undefined {
    const rows = this.sql.exec(
      `SELECT payload FROM vantage_conversations WHERE url = ?`, url,
    ).toArray() as Row[];
    return rows[0] ? JSON.parse(String(rows[0].payload)) as RankedConversation : undefined;
  }

  rankedUrls(scorerVersion: string = SCORER_VERSION): Set<string> {
    const rows = this.sql.exec(
      `SELECT url FROM vantage_conversations WHERE scorer_version = ?`, scorerVersion,
    ).toArray() as Row[];
    return new Set(rows.map(row => String(row.url)));
  }

  listRanked(limit: number | null = 50): RankedConversation[] {
    const rows = (limit === null
      ? this.sql.exec(`SELECT payload FROM vantage_conversations ORDER BY overall DESC`)
      : this.sql.exec(
        `SELECT payload FROM vantage_conversations ORDER BY overall DESC LIMIT ?`, limit,
      )).toArray() as Row[];
    return rows.map(row => JSON.parse(String(row.payload)) as RankedConversation);
  }
}

export class SqliteRunStore implements RunStore {
  constructor(private readonly sql: SqlExecutor) {
    sql.exec(RUN_DDL);
    sql.exec(SCAN_STATE_DDL);
  }

  getRun(operationId: string): RunRecord | undefined {
    const rows = this.sql.exec(
      `SELECT * FROM vantage_runs WHERE operation_id = ?`, operationId,
    ).toArray() as Row[];
    const row = rows[0];
    if (!row) return undefined;
    const run: RunRecord = {
      operationId: String(row.operation_id),
      agent: String(row.agent),
      workspaceId: String(row.workspace_id),
      status: row.status as RunRecord["status"],
      startedAt: String(row.started_at),
      ...(row.finished_at != null ? { finishedAt: String(row.finished_at) } : {}),
      ...(row.error != null ? { error: String(row.error) } : {}),
      milestones: JSON.parse(String(row.milestones)) as RunMilestone[],
    };
    const state = (this.sql.exec(
      `SELECT * FROM vantage_scan_run_state WHERE operation_id = ?`, operationId,
    ).toArray() as Row[])[0];
    if (state) {
      run.scanRequest = JSON.parse(String(state.request)) as RunRecord["scanRequest"];
      run.checkpoints = JSON.parse(String(state.checkpoints)) as RunRecord["checkpoints"];
      if (state.result != null) run.result = JSON.parse(String(state.result)) as ScanResult;
    }
    return run;
  }

  beginRun(run: RunRecord): void {
    this.sql.exec(
      `INSERT OR REPLACE INTO vantage_runs
        (operation_id, agent, workspace_id, status, started_at, finished_at, error, milestones)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
      run.operationId, run.agent, run.workspaceId, run.status, run.startedAt,
      JSON.stringify(run.milestones),
    );
    if (run.scanRequest) this.writeScanState(run);
  }

  resumeRun(operationId: string): void {
    this.sql.exec(
      `UPDATE vantage_runs SET status = 'running', finished_at = NULL, error = NULL WHERE operation_id = ?`,
      operationId,
    );
  }

  addMilestone(operationId: string, milestone: RunMilestone): void {
    const run = this.getRun(operationId);
    if (!run) throw new Error(`Unknown run: ${operationId}`);
    if (run.milestones.some(item => item.key === milestone.key)) return;
    run.milestones.push(milestone);
    this.sql.exec(
      `UPDATE vantage_runs SET milestones = ? WHERE operation_id = ?`,
      JSON.stringify(run.milestones), operationId,
    );
  }

  saveScanCheckpoint(operationId: string, checkpoint: ScanSourceCheckpoint): void {
    const run = this.getRun(operationId);
    if (!run?.scanRequest) throw new Error(`Unknown scan run: ${operationId}`);
    (run.checkpoints ??= {})[checkpoint.sourceId] = checkpoint;
    this.writeScanState(run);
  }

  saveScanResult(operationId: string, result: ScanResult): void {
    const run = this.getRun(operationId);
    if (!run?.scanRequest) throw new Error(`Unknown scan run: ${operationId}`);
    run.result = result;
    this.writeScanState(run);
  }

  finishRun(operationId: string, status: "done" | "failed", finishedAt: string, error?: string): void {
    this.sql.exec(
      `UPDATE vantage_runs SET status = ?, finished_at = ?, error = ? WHERE operation_id = ?`,
      status, finishedAt, error ?? null, operationId,
    );
  }

  private writeScanState(run: RunRecord): void {
    if (!run.scanRequest) throw new Error(`Run ${run.operationId} has no scan request.`);
    this.sql.exec(
      `INSERT OR REPLACE INTO vantage_scan_run_state (operation_id, request, checkpoints, result)
       VALUES (?, ?, ?, ?)`,
      run.operationId,
      JSON.stringify(run.scanRequest),
      JSON.stringify(run.checkpoints ?? {}),
      run.result ? JSON.stringify(run.result) : null,
    );
  }
}

export class SqliteSourceCursorStore implements SourceCursorStore {
  constructor(private readonly sql: SqlExecutor) {
    sql.exec(CURSOR_DDL);
  }

  getCursor(workspaceId: string, sourceId: string): string | null | undefined {
    const rows = this.sql.exec(
      `SELECT cursor FROM vantage_source_cursors WHERE workspace_id = ? AND source_id = ?`,
      workspaceId, sourceId,
    ).toArray() as Row[];
    if (!rows[0]) return undefined;
    return rows[0].cursor === null ? null : String(rows[0].cursor);
  }

  putCursor(workspaceId: string, sourceId: string, cursor: string | null, updatedAt: string): void {
    this.sql.exec(
      `INSERT OR REPLACE INTO vantage_source_cursors (workspace_id, source_id, cursor, updated_at)
       VALUES (?, ?, ?, ?)`,
      workspaceId, sourceId, cursor, updatedAt,
    );
  }
}

export class SqliteApprovalStore implements ApprovalStore {
  constructor(private readonly sql: SqlExecutor) {
    sql.exec(APPROVAL_DDL);
  }

  getApproval(id: string): ApprovalRecord | undefined {
    const rows = this.sql.exec(`SELECT payload FROM vantage_approvals WHERE id = ?`, id).toArray() as Row[];
    return rows[0] ? JSON.parse(String(rows[0].payload)) as ApprovalRecord : undefined;
  }

  putApproval(record: ApprovalRecord): void {
    this.sql.exec(
      `INSERT OR REPLACE INTO vantage_approvals (id, status, payload) VALUES (?, ?, ?)`,
      record.id, record.status, JSON.stringify(record),
    );
  }

  listApprovals(): ApprovalRecord[] {
    const rows = this.sql.exec(`SELECT payload FROM vantage_approvals`).toArray() as Row[];
    return rows.map(row => JSON.parse(String(row.payload)) as ApprovalRecord);
  }
}
