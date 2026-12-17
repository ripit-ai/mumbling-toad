/** `PRAGMA application_id` stamped on every MumblingToad database: 'MTOD' as a big-endian int32. */
export const APPLICATION_ID = 0x4d544f44;

/** Columns of the version 1 `sessions` table, used to recognise databases created before APPLICATION_ID. */
export const V1_SESSION_COLUMNS: readonly string[] = [
    'id', 'start_url', 'options_json', 'scope_host', 'status', 'created_at', 'started_at', 'ended_at',
    'updated_at', 'app_version', 'crawlee_version', 'owner_pid', 'heartbeat_at', 'stats_json',
    'paused_duration_ms', 'analysis_status', 'analysis_completed_at',
];

/**
 * Append-only list of migrations: index `i` upgrades the database to version `i + 1`.
 * Never edit an existing entry once released; add a new one instead.
 */
export const MIGRATIONS: readonly string[] = [
    // Version 1 (APPLICATION_ID was added before the first release)
    `
PRAGMA application_id = ${APPLICATION_ID};

CREATE TABLE sessions (
    id INTEGER PRIMARY KEY,
    start_url TEXT NOT NULL,
    options_json TEXT NOT NULL,
    scope_host TEXT,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    ended_at INTEGER,
    updated_at INTEGER NOT NULL,
    app_version TEXT,
    crawlee_version TEXT,
    owner_pid INTEGER,
    heartbeat_at INTEGER,
    stats_json TEXT,
    paused_duration_ms INTEGER NOT NULL DEFAULT 0,
    analysis_status TEXT,
    analysis_completed_at INTEGER
);

CREATE TABLE urls (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    id INTEGER NOT NULL,
    url TEXT NOT NULL,
    PRIMARY KEY (session_id, id)
);
CREATE UNIQUE INDEX urls_session_url ON urls (session_id, url);

CREATE TABLE pages (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    url_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    final_url_id INTEGER,
    status_code INTEGER,
    fetch_status TEXT NOT NULL,
    error_message TEXT,
    content_type TEXT,
    response_time_ms INTEGER,
    crawl_depth INTEGER,
    title TEXT,
    meta_description TEXT,
    h1 TEXT,
    word_count INTEGER,
    canonical TEXT,
    meta_robots TEXT,
    x_robots_tag TEXT,
    is_indexable INTEGER,
    indexability_reasons_json TEXT,
    redirect_url_id INTEGER,
    redirect_type TEXT,
    inlinks_count INTEGER,
    unique_inlinks_count INTEGER,
    outlinks_count INTEGER,
    crawled_at INTEGER,
    PRIMARY KEY (session_id, url_id)
);
CREATE UNIQUE INDEX pages_session_url ON pages (session_id, url_id);
CREATE INDEX pages_session_seq ON pages (session_id, seq);

CREATE TABLE links (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    from_url_id INTEGER NOT NULL,
    to_url_id INTEGER NOT NULL,
    type TEXT NOT NULL,
    anchor TEXT,
    rel TEXT,
    nofollow INTEGER,
    is_internal INTEGER,
    position INTEGER
);
CREATE INDEX links_session_to ON links (session_id, to_url_id);
CREATE INDEX links_session_from ON links (session_id, from_url_id);

CREATE TABLE queue (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    id INTEGER NOT NULL,
    unique_key TEXT NOT NULL,
    url TEXT NOT NULL,
    request_json TEXT NOT NULL,
    state TEXT NOT NULL,
    locked_until INTEGER,
    handled_at INTEGER,
    PRIMARY KEY (session_id, id)
);
CREATE UNIQUE INDEX queue_session_key ON queue (session_id, unique_key);
CREATE INDEX queue_session_state_id ON queue (session_id, state, id);

CREATE TABLE redirect_chains (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    start_url_id INTEGER NOT NULL,
    final_url_id INTEGER,
    hops INTEGER NOT NULL,
    hop_url_ids_json TEXT NOT NULL,
    final_status_code INTEGER,
    is_loop INTEGER NOT NULL DEFAULT 0,
    has_temporary INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (session_id, start_url_id)
);
`,
    // Version 2: queue ordering key (forefront requests get a negative key; others use their id).
    `
ALTER TABLE queue ADD COLUMN order_key REAL;
UPDATE queue SET order_key = id;
CREATE INDEX queue_session_state_order ON queue (session_id, state, order_key, id);
`,
    // Version 3: path of a page's screenshot, relative to the database's folder.
    `
ALTER TABLE pages ADD COLUMN screenshot_path TEXT;
`,
];

export const SCHEMA_VERSION = MIGRATIONS.length;
