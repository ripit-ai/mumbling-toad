import { describe, expect, it } from 'vitest';
import { resolveLaunch, UsageError } from './launch.js';

describe('resolveLaunch', () => {
    it('treats a positional URL as a new session', () => {
        expect(resolveLaunch(['https://x'], {})).toEqual({ kind: 'new', url: 'https://x' });
    });

    it('starts a list crawl with --list, alone', () => {
        expect(resolveLaunch([], { list: 'urls.txt' })).toEqual({ kind: 'new', list: 'urls.txt' });
        expect(() => resolveLaunch(['https://x'], { list: 'urls.txt' })).toThrow(UsageError);
        expect(() => resolveLaunch([], { list: 'urls.txt', resume: 3 })).toThrow('Use only one of --list, --resume');
    });

    it('starts a new session with no URL when nothing is given', () => {
        expect(resolveLaunch([], {})).toEqual({ kind: 'new' });
    });

    it('resolves each session flag', () => {
        expect(resolveLaunch([], { resume: 3 })).toEqual({ kind: 'resume', id: 3 });
        expect(resolveLaunch([], { restart: 4 })).toEqual({ kind: 'restart', id: 4 });
        expect(resolveLaunch([], { open: 2 })).toEqual({ kind: 'open', id: 2 });
        expect(resolveLaunch([], { sessions: true })).toEqual({ kind: 'list' });
        expect(resolveLaunch([], { deleteSession: 2, yes: true })).toEqual({ kind: 'delete', id: 2, yes: true });
    });

    it('defaults delete to asking for confirmation', () => {
        expect(resolveLaunch([], { deleteSession: 2 })).toEqual({ kind: 'delete', id: 2, yes: false });
    });

    it('rejects more than one session flag', () => {
        expect(() => resolveLaunch([], { resume: 3, restart: 4 })).toThrow(UsageError);
        expect(() => resolveLaunch([], { sessions: true, open: 1 })).toThrow(UsageError);
    });

    it('rejects a positional URL together with a session flag', () => {
        expect(() => resolveLaunch(['https://x'], { open: 2 })).toThrow(UsageError);
        expect(() => resolveLaunch(['https://x'], { sessions: true })).toThrow(UsageError);
    });

    it('rejects ids that are not positive integers', () => {
        expect(() => resolveLaunch([], { resume: Number.NaN })).toThrow(UsageError);
        expect(() => resolveLaunch([], { open: 1.5 })).toThrow(UsageError);
        expect(() => resolveLaunch([], { deleteSession: 0 })).toThrow(UsageError);
    });
});
