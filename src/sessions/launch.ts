/** Pure resolution of the CLI's positional input and session flags into one launch plan. */

export type LaunchPlan =
    | { kind: 'new'; url?: string; list?: string }
    | { kind: 'resume'; id: number }
    | { kind: 'restart'; id: number }
    | { kind: 'open'; id: number }
    | { kind: 'list' }
    | { kind: 'install-browser' }
    | { kind: 'delete'; id: number; yes: boolean };

export interface LaunchFlags {
    /** `--list <file | - | sitemap URL>`: a list-mode crawl. */
    list?: string;
    installBrowser?: boolean;
    sessions?: boolean;
    resume?: number;
    restart?: number;
    open?: number;
    deleteSession?: number;
    yes?: boolean;
}

/** A command-line mistake: the CLI prints the message on stderr and exits 1. */
export class UsageError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'UsageError';
    }
}

const ID_FLAGS = [
    ['resume', '--resume'],
    ['restart', '--restart'],
    ['open', '--open'],
    ['deleteSession', '--delete-session'],
] as const;

function checkId(name: string, value: number): number {
    if (!Number.isInteger(value) || value < 1) {
        throw new UsageError(`${name} expects a session id (a positive integer)`);
    }
    return value;
}

export function resolveLaunch(input: string[], flags: LaunchFlags): LaunchPlan {
    const given: string[] = [];
    if (flags.list !== undefined) given.push('--list');
    if (flags.installBrowser) given.push('--install-browser');
    if (flags.sessions) given.push('--sessions');
    for (const [key, name] of ID_FLAGS) {
        if (flags[key] !== undefined) given.push(name);
    }

    if (given.length > 1) {
        throw new UsageError(`Use only one of ${given.join(', ')}`);
    }
    const url = input[0];
    if (given.length === 1 && url !== undefined) {
        throw new UsageError(`A URL can't be combined with ${given[0]}`);
    }

    if (flags.list !== undefined) return { kind: 'new', list: flags.list };
    if (flags.installBrowser) return { kind: 'install-browser' };
    if (flags.sessions) return { kind: 'list' };
    if (flags.resume !== undefined) return { kind: 'resume', id: checkId('--resume', flags.resume) };
    if (flags.restart !== undefined) return { kind: 'restart', id: checkId('--restart', flags.restart) };
    if (flags.open !== undefined) return { kind: 'open', id: checkId('--open', flags.open) };
    if (flags.deleteSession !== undefined) {
        return { kind: 'delete', id: checkId('--delete-session', flags.deleteSession), yes: flags.yes ?? false };
    }
    return url === undefined ? { kind: 'new' } : { kind: 'new', url };
}
