import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";

/**
 * Conversation token usage straight from the kernel's own local agent stores.
 *
 * The kernel keeps every transcript event (including each model call's usage) in
 * `<kernel-state>/agents/<agentId>/agent/openclaw-agent.sqlite`. Reading that file
 * locally answers `/api/usage` in milliseconds instead of asking the kernel
 * process to re-scan whole session histories over RPC.
 */

type UsageTotals = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
};

type ModelUsage = UsageTotals & {
  provider: string;
  model: string;
  count: number;
};

/** Incrementally folded totals for one kernel session, persisted between requests. */
type SessionCache = {
  seq: number;
  count: number;
  watermark: string | null;
  firstActivity: number;
  lastActivity: number;
  totals: UsageTotals;
  calls: number;
  models: Record<string, ModelUsage>;
};

type CacheFile = { version: 1; sessions: Record<string, SessionCache> };

export type LocalUsageSession = {
  key: string;
  agentId: string;
  sessionId: string;
  usage: {
    sessionId: string;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    totalTokens: number;
    modelUsage: { provider: string; model: string; count: number; totals: UsageTotals }[];
    latency: { count: number };
    firstActivity: number;
    lastActivity: number;
  };
};

export type LocalUsageRun = {
  sessionKey: string;
  startedAt: number;
  completedAt: number | null;
};

type EventRow = {
  seq?: number;
  event_json: string | null;
  event_zstd: Uint8Array | null;
  created_at?: number;
};

function emptyTotals(): UsageTotals {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function hasUsage(usage: Record<string, unknown>): boolean {
  return (
    finite(usage.totalTokens) > 0 || finite(usage.input) > 0 || finite(usage.output) > 0
  );
}

function addUsage(target: UsageTotals, usage: Record<string, unknown>): void {
  target.input += finite(usage.input);
  target.output += finite(usage.output);
  target.cacheRead += finite(usage.cacheRead);
  target.cacheWrite += finite(usage.cacheWrite);
  target.totalTokens += finite(usage.totalTokens);
}

function emptySessionCache(): SessionCache {
  return {
    seq: 0,
    count: 0,
    watermark: null,
    firstActivity: 0,
    lastActivity: 0,
    totals: emptyTotals(),
    calls: 0,
    models: {},
  };
}

function agentIdOf(sessionKey: string): string | null {
  const match = /^agent:([^:]+):/.exec(sessionKey);
  return match?.[1] ?? null;
}

function decodeEvent(row: EventRow): { message?: Record<string, unknown> } | null {
  try {
    const text = row.event_json
      ? row.event_json
      : row.event_zstd
        ? zstdDecompressSync(row.event_zstd).toString("utf8")
        : null;
    if (!text) return null;
    if (!text.includes('"message"') || !text.includes('"usage"')) return null;
    const parsed = JSON.parse(text) as { message?: Record<string, unknown> };
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** First event seq at or after a timestamp, found by binary search over appended rows. */
function timestampFloor(db: DatabaseSync, sessionId: string, floor: number, maxSeq: number): number {
  const read = db.prepare("SELECT created_at FROM transcript_events WHERE session_id = ? AND seq = ?");
  const previous = db.prepare(
    "SELECT created_at FROM transcript_events WHERE session_id = ? AND seq < ? ORDER BY seq DESC LIMIT 1",
  );
  let low = 0;
  let high = maxSeq;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    let row = read.get(sessionId, middle) as { created_at?: unknown } | undefined;
    if (!row) {
      row = previous.get(sessionId, middle) as { created_at?: unknown } | undefined;
    }
    const created = typeof row?.created_at === "number" ? row.created_at : null;
    if (created !== null && created >= floor) high = middle;
    else low = middle + 1;
  }
  return low;
}

export class LocalUsage {
  private readonly root: string;
  private readonly cacheFile: string;
  private readonly dbs = new Map<string, DatabaseSync | null>();
  private cache: CacheFile | null = null;
  private dirty = false;

  constructor(kernelStateRoot: string, cacheFile: string) {
    this.root = kernelStateRoot;
    this.cacheFile = cacheFile;
  }

  /** Queue a session update and fold every new transcript event into the cached totals. */
  session(sessionKey: string): LocalUsageSession | null {
    const agentId = agentIdOf(sessionKey);
    if (!agentId) return null;
    const db = this.db(agentId);
    if (!db) return null;
    let sessionIds: string[];
    try {
      sessionIds = (
        db
          .prepare(
            "SELECT session_id FROM session_windows WHERE session_key = ? ORDER BY updated_at DESC",
          )
          .all(sessionKey) as { session_id?: unknown }[]
      )
        .map((row) => (typeof row.session_id === "string" ? row.session_id : ""))
        .filter(Boolean);
    } catch {
      return null;
    }
    if (!sessionIds.length) return null;
    let merged: SessionCache | null = null;
    for (const sessionId of sessionIds) {
      const state = this.syncSession(agentId, db, sessionId);
      if (!state) continue;
      if (!merged) {
        merged = { ...state, totals: { ...state.totals }, models: { ...state.models } };
        continue;
      }
      mergeSessionCache(merged, state);
    }
    if (!merged) return null;
    return {
      key: sessionKey,
      agentId,
      sessionId: sessionIds[0]!,
      usage: {
        sessionId: sessionIds[0]!,
        input: merged.totals.input,
        output: merged.totals.output,
        cacheRead: merged.totals.cacheRead,
        cacheWrite: merged.totals.cacheWrite,
        totalTokens: merged.totals.totalTokens,
        modelUsage: Object.values(merged.models)
          .sort((a, b) => b.count - a.count)
          .map((entry) => ({
            provider: entry.provider,
            model: entry.model,
            count: entry.count,
            totals: {
              input: entry.input,
              output: entry.output,
              cacheRead: entry.cacheRead,
              cacheWrite: entry.cacheWrite,
              totalTokens: entry.totalTokens,
            },
          })),
        latency: { count: merged.calls },
        firstActivity: merged.firstActivity,
        lastActivity: merged.lastActivity,
      },
    };
  }

  /** Raw per-call usage the latest run produced, read from the tail of its session. */
  callsForRun(run: LocalUsageRun): Record<string, unknown>[] {
    const agentId = agentIdOf(run.sessionKey);
    if (!agentId) return [];
    const db = this.db(agentId);
    if (!db) return [];
    let sessionIds: string[];
    try {
      sessionIds = (
        db
          .prepare(
            "SELECT session_id FROM session_windows WHERE session_key = ? ORDER BY updated_at DESC",
          )
          .all(run.sessionKey) as { session_id?: unknown }[]
      )
        .map((row) => (typeof row.session_id === "string" ? row.session_id : ""))
        .filter(Boolean);
    } catch {
      return [];
    }
    const calls: { timestamp: number; usage: Record<string, unknown> }[] = [];
    const margin = 60_000;
    const floor = run.startedAt - margin;
    const ceiling = (run.completedAt ?? Date.now()) + margin;
    for (const sessionId of sessionIds) {
      let rows: Iterable<EventRow>;
      try {
        const maxSeqRow = db
          .prepare("SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM transcript_events WHERE session_id = ?")
          .get(sessionId) as { maxSeq?: unknown } | undefined;
        const maxSeq = typeof maxSeqRow?.maxSeq === "number" ? maxSeqRow.maxSeq : 0;
        const firstSeq = timestampFloor(db, sessionId, floor, maxSeq);
        rows = db
          .prepare(
            "SELECT seq, event_json, event_zstd, created_at FROM transcript_events WHERE session_id = ? AND seq >= ? AND message_role = 'assistant' ORDER BY seq",
          )
          .iterate(sessionId, firstSeq) as Iterable<EventRow>;
      } catch {
        continue;
      }
      for (const row of rows) {
        if (typeof row.created_at === "number" && row.created_at > ceiling) break;
        const event = decodeEvent(row);
        const message = event?.message;
        if (!message || message.role !== "assistant") continue;
        const usage = message.usage;
        if (!usage || typeof usage !== "object") continue;
        const uptime = typeof message.timestamp === "number" ? message.timestamp : row.created_at;
        if (typeof uptime !== "number" || uptime < run.startedAt) continue;
        if (run.completedAt !== null && uptime > run.completedAt) continue;
        const report = (usage as Record<string, unknown>).usageReport;
        const available =
          report &&
          typeof report === "object" &&
          "state" in report &&
          (report as { state?: unknown }).state === "available";
        const placeholder =
          !available &&
          ["input", "output", "totalTokens", "cacheRead", "cacheWrite"].every(
            (field) => (usage as Record<string, unknown>)[field] === 0,
          );
        if (placeholder) continue;
        const record = usage as Record<string, unknown>;
        calls.push({ timestamp: uptime, usage: record });
      }
    }
    return calls
      .sort((a, b) => a.timestamp - b.timestamp)
      .map((entry) => entry.usage as Record<string, unknown>);
  }

  /** Persist folded totals once and release every open database handle. */
  close(): void {
    for (const db of this.dbs.values()) {
      try {
        db?.close();
      } catch {
        // The handle is gone; nothing left to release.
      }
    }
    this.dbs.clear();
    if (this.dirty) this.writeCache();
  }

  private db(agentId: string): DatabaseSync | null {
    if (this.dbs.has(agentId)) return this.dbs.get(agentId) ?? null;
    const file = join(this.root, "agents", agentId, "agent", "openclaw-agent.sqlite");
    let opened: DatabaseSync | null = null;
    if (existsSync(file)) {
      try {
        opened = new DatabaseSync(file, { readOnly: true });
      } catch {
        opened = null;
      }
    }
    this.dbs.set(agentId, opened);
    return opened;
  }

  private state(): CacheFile {
    if (this.cache) return this.cache;
    let sessions: Record<string, SessionCache> = {};
    try {
      if (existsSync(this.cacheFile)) {
        const parsed = JSON.parse(readFileSync(this.cacheFile, "utf8")) as Partial<CacheFile>;
        if (parsed && parsed.version === 1 && parsed.sessions && typeof parsed.sessions === "object") {
          sessions = parsed.sessions;
        }
      }
    } catch {
      sessions = {};
    }
    this.cache = { version: 1, sessions };
    return this.cache;
  }

  private writeCache(): void {
    if (!this.cache) return;
    try {
      const temporary = `${this.cacheFile}.tmp`;
      writeFileSync(temporary, JSON.stringify(this.cache));
      renameSync(temporary, this.cacheFile);
      this.dirty = false;
    } catch {
      // A cache that cannot be written only costs a rescan later.
    }
  }

  private watermark(db: DatabaseSync, sessionId: string): string | null {
    try {
      const row = db
        .prepare(
          "SELECT generation, updated_at FROM transcript_rewrite_watermarks WHERE session_id = ?",
        )
        .get(sessionId) as { generation?: unknown; updated_at?: unknown } | undefined;
      if (!row) return null;
      return `${String(row.generation ?? "")}:${String(row.updated_at ?? "")}`;
    } catch {
      return null;
    }
  }

  private syncSession(
    agentId: string,
    db: DatabaseSync,
    sessionId: string,
  ): SessionCache | null {
    const cacheKey = `${agentId}\u0000${sessionId}`;
    const state = this.state();
    const cached = state.sessions[cacheKey];
    let maxSeq = 0;
    let count = 0;
    try {
      const meta = db
        .prepare(
          "SELECT COALESCE(MAX(seq), 0) AS maxSeq, COUNT(*) AS count FROM transcript_events WHERE session_id = ?",
        )
        .get(sessionId) as { maxSeq?: unknown; count?: unknown } | undefined;
      maxSeq = typeof meta?.maxSeq === "number" ? meta.maxSeq : 0;
      count = typeof meta?.count === "number" ? meta.count : 0;
    } catch {
      return cached ?? null;
    }
    const watermark = this.watermark(db, sessionId);
    if (
      cached &&
      cached.watermark === watermark &&
      cached.seq === maxSeq &&
      cached.count === count
    ) {
      return cached;
    }
    const incremental = Boolean(
      cached &&
        cached.watermark === watermark &&
        maxSeq >= cached.seq &&
        count >= cached.count,
    );
    const next: SessionCache = incremental && cached
      ? {
          seq: cached.seq,
          count: cached.count,
          watermark,
          firstActivity: cached.firstActivity,
          lastActivity: cached.lastActivity,
          totals: { ...cached.totals },
          calls: cached.calls,
          models: Object.fromEntries(
            Object.entries(cached.models).map(([key, entry]) => [key, { ...entry }]),
          ),
        }
      : { ...emptySessionCache(), watermark };
    const after = incremental && cached ? cached.seq : 0;
    try {
      const statement = db.prepare(
        "SELECT seq, event_json, event_zstd, created_at FROM transcript_events WHERE session_id = ? AND message_role = 'assistant' AND seq > ? ORDER BY seq",
      );
      for (const row of statement.iterate(sessionId, after) as Iterable<EventRow>) {
        if (typeof row.seq === "number" && row.seq > next.seq) next.seq = row.seq;
        const event = decodeEvent(row);
        const message = event?.message;
        if (!message || message.role !== "assistant") continue;
        const usage = message.usage;
        if (!usage || typeof usage !== "object") continue;
        const record = usage as Record<string, unknown>;
        if (!hasUsage(record)) continue;
        const model = typeof message.model === "string" && message.model ? message.model : "unknown";
        if (model === "delivery-mirror") continue;
        const provider =
          typeof message.provider === "string" && message.provider ? message.provider : "unknown";
        addUsage(next.totals, record);
        next.calls += 1;
        const modelKey = `${provider}\u0000${model}`;
        let bucket = next.models[modelKey];
        if (!bucket) {
          bucket = { provider, model, count: 0, ...emptyTotals() };
          next.models[modelKey] = bucket;
        }
        bucket.count += 1;
        addUsage(bucket, record);
        const timestamp =
          typeof message.timestamp === "number"
            ? message.timestamp
            : typeof row.created_at === "number"
              ? row.created_at
              : 0;
        if (timestamp > 0) {
          if (next.firstActivity <= 0 || timestamp < next.firstActivity)
            next.firstActivity = timestamp;
          if (timestamp > next.lastActivity) next.lastActivity = timestamp;
        }
      }
    } catch {
      if (incremental) return cached ?? null;
    }
    next.seq = Math.max(next.seq, maxSeq);
    next.count = count;
    next.watermark = watermark;
    state.sessions[cacheKey] = next;
    this.dirty = true;
    return next;
  }
}

function mergeSessionCache(target: SessionCache, source: SessionCache): void {
  target.totals.input += source.totals.input;
  target.totals.output += source.totals.output;
  target.totals.cacheRead += source.totals.cacheRead;
  target.totals.cacheWrite += source.totals.cacheWrite;
  target.totals.totalTokens += source.totals.totalTokens;
  target.calls += source.calls;
  if (source.firstActivity > 0 && (target.firstActivity <= 0 || source.firstActivity < target.firstActivity))
    target.firstActivity = source.firstActivity;
  if (source.lastActivity > target.lastActivity) target.lastActivity = source.lastActivity;
  for (const [key, entry] of Object.entries(source.models)) {
    const bucket = target.models[key];
    if (!bucket) {
      target.models[key] = { ...entry };
      continue;
    }
    bucket.count += entry.count;
    bucket.input += entry.input;
    bucket.output += entry.output;
    bucket.cacheRead += entry.cacheRead;
    bucket.cacheWrite += entry.cacheWrite;
    bucket.totalTokens += entry.totalTokens;
  }
}
