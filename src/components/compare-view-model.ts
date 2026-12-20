import type { CompareKind, CompareSummary } from '../storage/compare.js';
import { previousSession } from '../storage/compare.js';
import type { Store } from '../storage/store.js';
import { formatTimestamp } from '../sessions/format.js';
import { sessionCounts } from '../sessions/lifecycle.js';

/** The `F` menu of the Compare view. */
export const COMPARE_KINDS: readonly { id: CompareKind; label: string }[] = [
    { id: 'changes', label: 'Changes (added, removed, changed)' },
    { id: 'added', label: 'Added URLs' },
    { id: 'removed', label: 'Removed URLs' },
    { id: 'changed', label: 'Changed URLs' },
    { id: 'new-issues', label: 'New issues' },
    { id: 'fixed-issues', label: 'Fixed issues' },
];

/** At most this many sessions in the `C` menu. */
const MAX_BASELINES = 15;

export function compareHeader(baselineId: number, s: CompareSummary): string {
    return `Compared with #${baselineId}: +${s.added} added · −${s.removed} removed · ${s.changed} changed · issues +${s.newIssues} new / −${s.fixedIssues} fixed`;
}

/**
 * The `C` menu: the other sessions, newest first, with the one `--compare-with previous` would pick first and
 * marked `previous`. A session of another site or list names it.
 */
export function baselineOptions(store: Store, sessionId: number): { id: number; label: string }[] {
    const current = store.sessions.get(sessionId);
    const previous = previousSession(store, sessionId);
    const { pages } = sessionCounts(store);
    const others = store.sessions.list().filter((s) => s.id !== sessionId).sort((a, b) => b.id - a.id);
    const ordered = previous ? [previous, ...others.filter((s) => s.id !== previous.id)] : others;
    return ordered.slice(0, MAX_BASELINES).map((s) => {
        const n = pages.get(s.id) ?? 0;
        const parts = [`#${s.id}`, formatTimestamp(s.startedAt ?? s.createdAt), `${n} page${n === 1 ? '' : 's'}`, s.status];
        const sameSite = current && s.mode === current.mode && (s.mode === 'list' ? s.listSource === current.listSource : s.startUrl === current.startUrl);
        if (!sameSite) parts.push(s.mode === 'list' ? `list: ${s.listSource ?? ''}` : s.startUrl);
        if (s.id === previous?.id) parts.push('previous');
        return { id: s.id, label: parts.join(' · ') };
    });
}
