import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { CrawlOptions, CrawlStats, SessionStatus } from '../crawler/types.js';
import { DEFAULT_CRAWL_OPTIONS } from '../constants.js';

export type { SessionStatus };

export interface SessionRecord {
    id: number;
    startUrl: string;
    options: CrawlOptions;
    status: SessionStatus;
    scopeHost: string | null;
    createdAt: number;
    startedAt: number | null;
    endedAt: number | null;
    updatedAt: number;
    appVersion: string;
    crawleeVersion: string;
    ownerPid: number | null;
    heartbeatAt: number | null;
    stats: CrawlStats | null;
    pausedDurationMs: number;
    analysisStatus: string | null;
    analysisCompletedAt: number | null;
    /** When sitemap discovery completed for this session; null until then (a restart clears it). */
    sitemapsReadAt: number | null;
    /** `list`: crawls its stored URL list without following links; `spider`: crawls from its start URL. */
    mode: SessionMode;
    /** Where a list session's URLs came from (file name, `stdin` or a sitemap URL); null for spider sessions. */
    listSource: string | null;
}

export type SessionMode = 'spider' | 'list';

export const HEARTBEAT_INTERVAL_MS = 5_000;
export const STALE_HEARTBEAT_MS = 30_000;

export class SessionLockedError extends Error {
    constructor(
        readonly sessionId: number,
        readonly ownerPid: number,
    ) {
        super(`Session ${sessionId} is being crawled by process ${ownerPid}`);
        this.name = 'SessionLockedError';
    }
}

function defaultIsAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        // EPERM means the process exists but belongs to someone else.
        return (e as NodeJS.ErrnoException).code === 'EPERM';
    }
}

type Row = Record<string, SQLInputValue | null>;

function rowToSession(r: Row): SessionRecord {
    return {
        id: r['id'] as number,
        startUrl: r['start_url'] as string,
        // Over the defaults: sessions stored by an older version lack options added since (e.g. robotsUserAgent).
        options: { ...DEFAULT_CRAWL_OPTIONS, ...(JSON.parse(r['options_json'] as string) as Partial<CrawlOptions>) },
        status: r['status'] as SessionStatus,
        scopeHost: r['scope_host'] as string | null,
        createdAt: r['created_at'] as number,
        startedAt: r['started_at'] as number | null,
        endedAt: r['ended_at'] as number | null,
        updatedAt: r['updated_at'] as number,
        appVersion: r['app_version'] as string,
        crawleeVersion: r['crawlee_version'] as string,
        ownerPid: r['owner_pid'] as number | null,
        heartbeatAt: r['heartbeat_at'] as number | null,
        stats: r['stats_json'] ? (JSON.parse(r['stats_json'] as string) as CrawlStats) : null,
        pausedDurationMs: r['paused_duration_ms'] as number,
        analysisStatus: r['analysis_status'] as string | null,
        analysisCompletedAt: r['analysis_completed_at'] as number | null,
        sitemapsReadAt: (r['sitemaps_read_at'] as number | null) ?? null,
        mode: r['mode'] === 'list' ? 'list' : 'spider',
        listSource: (r['list_source'] as string | null) ?? null,
    };
}

const COLUMNS: Record<string, string> = {
    startUrl: 'start_url',
    options: 'options_json',
    status: 'status',
    scopeHost: 'scope_host',
    startedAt: 'started_at',
    endedAt: 'ended_at',
    appVersion: 'app_version',
    crawleeVersion: 'crawlee_version',
    ownerPid: 'owner_pid',
    heartbeatAt: 'heartbeat_at',
    stats: 'stats_json',
    pausedDurationMs: 'paused_duration_ms',
    analysisStatus: 'analysis_status',
    analysisCompletedAt: 'analysis_completed_at',
    sitemapsReadAt: 'sitemaps_read_at',
    mode: 'mode',
    listSource: 'list_source',
};

export class SessionRepo {
    constructor(
        private readonly db: DatabaseSync,
        private readonly isAlive: (pid: number) => boolean = defaultIsAlive,
        private readonly pid: number = process.pid,
    ) {}

    create(input: {
        startUrl: string;
        options: CrawlOptions;
        appVersion: string;
        crawleeVersion: string;
    }): SessionRecord {
        const now = Date.now();
        const res = this.db
            .prepare(
                `INSERT INTO sessions (start_url, options_json, status, created_at, started_at, updated_at, app_version, crawlee_version)
                 VALUES (?, ?, 'running', ?, ?, ?, ?, ?)`,
            )
            .run(input.startUrl, JSON.stringify(input.options), now, now, now, input.appVersion, input.crawleeVersion);
        return this.getRaw(Number(res.lastInsertRowid)) as SessionRecord;
    }

    get(id: number): SessionRecord | undefined {
        this.reconcileStale();
        return this.getRaw(id);
    }

    list(): SessionRecord[] {
        this.reconcileStale();
        return this.db
            .prepare('SELECT * FROM sessions ORDER BY created_at DESC, id DESC')
            .all()
            .map((r) => rowToSession(r as Row));
    }

    update(id: number, patch: Partial<Omit<SessionRecord, 'id' | 'createdAt'>>): void {
        const sets: string[] = [];
        const values: SQLInputValue[] = [];
        for (const [key, value] of Object.entries(patch)) {
            const col = COLUMNS[key];
            if (!col || value === undefined) continue;
            sets.push(`${col} = ?`);
            values.push(key === 'options' || key === 'stats' ? (value === null ? null : JSON.stringify(value)) : (value as SQLInputValue));
        }
        sets.push('updated_at = ?');
        values.push(Date.now(), id);
        this.db.prepare(`UPDATE sessions SET ${sets.join(', ')} WHERE id = ?`).run(...values);
    }

    delete(id: number): void {
        this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    }

    /** The pid of another live process holding a fresh lock on the session, else null. */
    lockedBy(s: SessionRecord, now: number = Date.now()): number | null {
        if (
            s.ownerPid !== null &&
            s.ownerPid !== this.pid &&
            s.heartbeatAt !== null &&
            now - s.heartbeatAt <= STALE_HEARTBEAT_MS &&
            this.isAlive(s.ownerPid)
        ) {
            return s.ownerPid;
        }
        return null;
    }

    acquireLock(id: number, now: number = Date.now()): void {
        // BEGIN IMMEDIATE takes the write lock up front so check-and-set is atomic across processes.
        this.db.exec('BEGIN IMMEDIATE');
        try {
            const s = this.getRaw(id);
            if (!s) throw new Error(`Session ${id} not found`);
            const owner = this.lockedBy(s, now);
            if (owner !== null) throw new SessionLockedError(id, owner);
            this.db
                .prepare('UPDATE sessions SET owner_pid = ?, heartbeat_at = ?, updated_at = ? WHERE id = ?')
                .run(this.pid, now, Date.now(), id);
            this.db.exec('COMMIT');
        } catch (e) {
            this.db.exec('ROLLBACK');
            throw e;
        }
    }

    /**
     * Refresh this process's lock. Returns false (and writes nothing) when this process no longer owns
     * the session, e.g. another process took over a lock it found stale.
     */
    heartbeat(id: number, now: number = Date.now()): boolean {
        const { changes } = this.db
            .prepare('UPDATE sessions SET heartbeat_at = ? WHERE id = ? AND owner_pid = ?')
            .run(now, id, this.pid);
        return Number(changes) > 0;
    }

    releaseLock(id: number): void {
        this.db
            .prepare('UPDATE sessions SET owner_pid = NULL, heartbeat_at = NULL, updated_at = ? WHERE id = ? AND owner_pid = ?')
            .run(Date.now(), id, this.pid);
    }

    /**
     * Mark a `running` session `stopped` and clear its lock, but only if no other process owns it (its
     * owner is this process or nobody). Returns whether it changed. Used when a crawl failed to start.
     */
    stopIfUnowned(id: number): boolean {
        const { changes } = this.db
            .prepare(
                `UPDATE sessions SET status = 'stopped', owner_pid = NULL, heartbeat_at = NULL, updated_at = ?
                 WHERE id = ? AND status = 'running' AND (owner_pid IS NULL OR owner_pid = ?)`,
            )
            .run(Date.now(), id, this.pid);
        return Number(changes) > 0;
    }

    reconcileStale(now: number = Date.now()): void {
        const rows = this.db
            .prepare(
                "SELECT id, owner_pid, heartbeat_at, updated_at FROM sessions WHERE status IN ('running', 'paused')",
            )
            .all() as Row[];
        for (const r of rows) {
            const pid = r['owner_pid'] as number | null;
            const beat = (r['heartbeat_at'] as number | null) ?? (r['updated_at'] as number);
            const stale = now - beat > STALE_HEARTBEAT_MS;
            const dead = pid !== null && pid !== this.pid && !this.isAlive(pid);
            if (stale || dead) {
                this.db
                    .prepare(
                        `UPDATE sessions SET status = 'interrupted', owner_pid = NULL, heartbeat_at = NULL, updated_at = ?
                         WHERE id = ? AND status IN ('running', 'paused')
                           AND COALESCE(heartbeat_at, updated_at) = ? AND owner_pid IS ?`,
                    )
                    .run(now, r['id'] as number, beat, pid);
            }
        }
    }

    private getRaw(id: number): SessionRecord | undefined {
        const r = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
        return r ? rowToSession(r as Row) : undefined;
    }
}
