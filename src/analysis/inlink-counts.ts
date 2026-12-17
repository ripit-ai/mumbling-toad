import type { Analysis } from './index.js';
import { analysisTransaction } from './transaction.js';

/**
 * Sets `inlinks_count` (hyperlinks into the page) and `unique_inlinks_count` (distinct linking pages) on
 * every page of the session; pages nobody links to get 0. Canonical, redirect and meta refresh edges are
 * not inlinks.
 */
export const inlinkCounts: Analysis = {
    id: 'inlink-counts',
    label: 'Inlink counts',
    async run({ store, sessionId, progress }) {
        analysisTransaction(store, sessionId, () => {
            store.db
                .prepare('UPDATE pages SET inlinks_count = 0, unique_inlinks_count = 0 WHERE session_id = ?')
                .run(sessionId);
            store.db
                .prepare(
                    `UPDATE pages SET inlinks_count = c.n, unique_inlinks_count = c.u
                     FROM (SELECT to_url_id, COUNT(*) AS n, COUNT(DISTINCT from_url_id) AS u
                           FROM links WHERE session_id = ? AND type = 'hyperlink' GROUP BY to_url_id) AS c
                     WHERE pages.session_id = ? AND pages.url_id = c.to_url_id`,
                )
                .run(sessionId, sessionId);
        });
        progress(100);
    },
};
