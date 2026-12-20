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
    // Version 4: audit fields (all nullable: old rows and non-HTML rows have none), link score, page issues.
    `
ALTER TABLE pages ADD COLUMN title_count INTEGER;
ALTER TABLE pages ADD COLUMN meta_description_count INTEGER;
ALTER TABLE pages ADD COLUMN h1_count INTEGER;
ALTER TABLE pages ADD COLUMN h1_2 TEXT;
ALTER TABLE pages ADD COLUMN h2_count INTEGER;
ALTER TABLE pages ADD COLUMN h2 TEXT;
ALTER TABLE pages ADD COLUMN first_heading_level INTEGER;
ALTER TABLE pages ADD COLUMN title_outside_head INTEGER;
ALTER TABLE pages ADD COLUMN meta_description_outside_head INTEGER;
ALTER TABLE pages ADD COLUMN canonical_outside_head INTEGER;
ALTER TABLE pages ADD COLUMN canonicals_json TEXT;
ALTER TABLE pages ADD COLUMN canonical_header TEXT;
ALTER TABLE pages ADD COLUMN directives_json TEXT;
ALTER TABLE pages ADD COLUMN security_json TEXT;
ALTER TABLE pages ADD COLUMN mixed_content_json TEXT;
ALTER TABLE pages ADD COLUMN insecure_form_count INTEGER;
ALTER TABLE pages ADD COLUMN unsafe_blank_count INTEGER;
ALTER TABLE pages ADD COLUMN protocol_relative_count INTEGER;
ALTER TABLE pages ADD COLUMN link_score REAL;

CREATE TABLE page_issues (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    url_id INTEGER NOT NULL,
    issue_id TEXT NOT NULL,
    source TEXT NOT NULL,
    detail TEXT,
    PRIMARY KEY (session_id, url_id, issue_id)
);
CREATE INDEX page_issues_session_issue ON page_issues (session_id, issue_id);
`,
    // Version 5: images. `page_images` holds each <img> of a fetched page (alt NULL: no alt attribute);
    // `images` holds fetched image responses, which are not pages. Queue rows for resources (images) are
    // served after the page budget is spent, through the partial index.
    `
CREATE TABLE images (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    url_id INTEGER NOT NULL,
    status_code INTEGER,
    fetch_status TEXT NOT NULL,
    error_message TEXT,
    content_type TEXT,
    size_bytes INTEGER,
    response_time_ms INTEGER,
    redirect_url_id INTEGER,
    crawled_at INTEGER,
    PRIMARY KEY (session_id, url_id)
);

CREATE TABLE page_images (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    page_url_id INTEGER NOT NULL,
    image_url_id INTEGER NOT NULL,
    alt TEXT,
    has_width INTEGER NOT NULL,
    has_height INTEGER NOT NULL,
    position INTEGER NOT NULL
);
CREATE INDEX page_images_session_page ON page_images (session_id, page_url_id);
CREATE INDEX page_images_session_image ON page_images (session_id, image_url_id, page_url_id);

ALTER TABLE queue ADD COLUMN is_resource INTEGER NOT NULL DEFAULT 0;
CREATE INDEX queue_session_resource ON queue (session_id, state, order_key, id) WHERE is_resource = 1;
`,
    // Version 6: XML sitemaps. `sitemaps` holds each sitemap file read (an index lists other sitemaps);
    // `sitemap_urls` which sitemap lists which URL. sessions.sitemaps_read_at marks discovery complete.
    `
CREATE TABLE sitemaps (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    url_id INTEGER NOT NULL,
    status_code INTEGER,
    fetch_status TEXT NOT NULL,
    error_message TEXT,
    url_count INTEGER NOT NULL,
    size_bytes INTEGER,
    is_index INTEGER NOT NULL,
    parent_url_id INTEGER,
    over_limit INTEGER NOT NULL,
    fetched_at INTEGER,
    PRIMARY KEY (session_id, url_id)
);

CREATE TABLE sitemap_urls (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    url_id INTEGER NOT NULL,
    sitemap_url_id INTEGER NOT NULL,
    PRIMARY KEY (session_id, url_id, sitemap_url_id)
) WITHOUT ROWID;
CREATE INDEX sitemap_urls_session_sitemap ON sitemap_urls (session_id, sitemap_url_id);

ALTER TABLE sessions ADD COLUMN sitemaps_read_at INTEGER;
`,
    // Version 7: list mode. A list session crawls the URLs of `list_urls` (kept across a restart, so the
    // same list is crawled again) instead of following links from its start URL.
    `
ALTER TABLE sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'spider';
ALTER TABLE sessions ADD COLUMN list_source TEXT;

CREATE TABLE list_urls (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    url TEXT NOT NULL,
    PRIMARY KEY (session_id, position)
) WITHOUT ROWID;
`,
    // Version 8: duplicate content. The content text's MD5 and MinHash signature, and a lorem ipsum flag.
    `
ALTER TABLE pages ADD COLUMN content_hash TEXT;
ALTER TABLE pages ADD COLUMN content_minhash BLOB;
ALTER TABLE pages ADD COLUMN lorem_ipsum INTEGER;
`,
    // Version 9: custom search and extraction values, by rule name.
    `
ALTER TABLE pages ADD COLUMN custom_json TEXT;
`,
    // Version 10: Open Graph / X Card tags and uncrawlable links.
    `
ALTER TABLE pages ADD COLUMN social_json TEXT;
ALTER TABLE pages ADD COLUMN uncrawlable_json TEXT;
`,
    // Version 11: hreflang alternates (also stored as links of type hreflang) and structured data.
    `
ALTER TABLE pages ADD COLUMN hreflang_json TEXT;
ALTER TABLE pages ADD COLUMN structured_json TEXT;
-- The hreflang analysis looks up a page's alternates, its alternates' return links and their first canonical:
-- partial indexes, so none of them scans a page's hyperlinks.
CREATE INDEX links_hreflang ON links (session_id, from_url_id, to_url_id) WHERE type = 'hreflang';
CREATE INDEX links_canonical ON links (session_id, from_url_id, position) WHERE type = 'canonical';
`,
    // Version 12: time to first byte and uncompressed HTML size.
    `
ALTER TABLE pages ADD COLUMN ttfb_ms INTEGER;
ALTER TABLE pages ADD COLUMN html_bytes INTEGER;
`,
    // Version 13: accessibility rules the page breaks.
    `
ALTER TABLE pages ADD COLUMN accessibility_json TEXT;
`,
    // Version 14: possible spelling mistakes.
    `
ALTER TABLE pages ADD COLUMN spelling_json TEXT;
`,
];

export const SCHEMA_VERSION = MIGRATIONS.length;
