import type { SessionRecord } from '../storage/sessions.js';
import { sanitizeForTerminal } from '../utils.js';

function pad2(n: number): string {
    return String(n).padStart(2, '0');
}

/** Local time as `YYYY-MM-DD HH:MM`, or `-` when unset. */
export function formatTimestamp(ms: number | null): string {
    if (ms === null) return '-';
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

const HEADERS = ['ID', 'STATUS', 'START URL', 'STARTED', 'ENDED', 'PAGES', 'QUEUED'];
/** Numeric columns are right-aligned. */
const RIGHT = new Set([0, 5, 6]);

/**
 * Plain-text, column-aligned session list for `--sessions`: a header plus one line per session.
 * Stored strings are sanitized: the database may come from someone else.
 */
/** How a list session is named in place of its start URL: `list: urls.txt (1,234 URLs)`. */
function listLabel(source: string | null, size: number): string {
    return `list: ${source ?? '?'} (${size.toLocaleString('en-US')} URL${size === 1 ? '' : 's'})`;
}

export function formatSessionList(
    sessions: SessionRecord[],
    pageCounts: Map<number, number>,
    queued: Map<number, number>,
    /** URLs in each list session's list. */
    listSizes: Map<number, number> = new Map(),
): string {
    const rows = sessions.map((s) => [
        String(s.id),
        sanitizeForTerminal(String(s.status)),
        sanitizeForTerminal(s.mode === 'list' ? listLabel(s.listSource, listSizes.get(s.id) ?? 0) : String(s.startUrl)),
        formatTimestamp(s.startedAt),
        formatTimestamp(s.endedAt),
        String(pageCounts.get(s.id) ?? 0),
        String(queued.get(s.id) ?? 0),
    ]);
    const all = [HEADERS, ...rows];
    const widths = HEADERS.map((_, c) => Math.max(...all.map((r) => r[c]!.length)));
    return all
        .map((r, i) =>
            r
                .map((cell, c) =>
                    // Header labels stay left-aligned so each one starts where its column starts.
                    RIGHT.has(c) && i > 0 ? cell.padStart(widths[c]!) : cell.padEnd(widths[c]!),
                )
                .join('  '),
        )
        .join('\n');
}
