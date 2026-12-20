/** Reading the URL list of a list-mode crawl: from a file, stdin, or a sitemap's URLs. */
import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { ImpitHttpClient } from '@crawlee/impit-client';
import { CredentialHttpClient } from '../credentials/http-client.js';
import type { Credentials } from '../credentials/resolve.js';
import { fetchCapped } from '../crawler/http-client.js';
import { DEFAULT_SITEMAP_LIMITS, discoverSitemaps } from '../crawler/sitemaps.js';
import { resolveHttpUrl } from '../utils.js';

/** Most URLs one list keeps. */
export const MAX_LIST_URLS = 1_000_000;

export interface UrlList {
    /** Canonical http(s) URLs, in list order, once each. */
    urls: string[];
    /** Non-blank, non-comment lines that are not http(s) URLs. */
    invalid: number;
    /** URLs dropped as repeats of an earlier one. */
    duplicates: number;
    /** URLs past `max`, not kept. */
    overLimit: number;
}

/** A list read for a crawl, with the source a session records (file name, `stdin` or the sitemap URL). */
export type LoadedList = UrlList & { source: string };

/** One URL per line: blank lines and `#` comments skipped, whitespace trimmed, http(s) only, repeats dropped. */
export function parseUrlList(text: string, max: number = MAX_LIST_URLS): UrlList {
    const out: UrlList = { urls: [], invalid: 0, duplicates: 0, overLimit: 0 };
    const seen = new Set<string>();
    // A sticky scan, not split(): a huge list never becomes a second array of every line.
    const lineRe = /[^\n]*/y;
    for (let at = 0; at <= text.length; ) {
        lineRe.lastIndex = at;
        const line = lineRe.exec(text)![0];
        at += line.length + 1;
        addUrl(out, seen, line.trim(), max, true);
    }
    return out;
}

function addUrl(out: UrlList, seen: Set<string>, raw: string, max: number, fromText: boolean): void {
    if (raw === '' || (fromText && raw.startsWith('#'))) return;
    const url = /^https?:\/\//i.test(raw) ? resolveHttpUrl(raw, raw) : null;
    if (url === null) {
        out.invalid++;
        return;
    }
    if (seen.has(url)) {
        out.duplicates++;
        return;
    }
    if (out.urls.length >= max) {
        out.overLimit++;
        return;
    }
    seen.add(url);
    out.urls.push(url);
}

export function listSourceKind(source: string): 'stdin' | 'sitemap' | 'file' {
    if (source === '-') return 'stdin';
    return /^https?:\/\//i.test(source) ? 'sitemap' : 'file';
}

export interface ListDeps {
    readStdin: () => Promise<string>;
    fetchSitemapUrls: (url: string) => Promise<string[]>;
}

/** Read a list from `source`: `-` (stdin), an http(s) sitemap URL, or a file path. */
export async function loadUrlList(source: string, deps: ListDeps): Promise<LoadedList> {
    const kind = listSourceKind(source);
    if (kind === 'stdin') return { ...parseUrlList(await deps.readStdin()), source: 'stdin' };
    if (kind === 'sitemap') {
        const out: UrlList = { urls: [], invalid: 0, duplicates: 0, overLimit: 0 };
        const seen = new Set<string>();
        for (const url of await deps.fetchSitemapUrls(source)) addUrl(out, seen, url, MAX_LIST_URLS, false);
        return { ...out, source };
    }
    if (!existsSync(source)) throw new Error(`List file not found: ${source}`);
    return { ...parseUrlList(readFileSync(source, 'utf8')), source: basename(source) };
}

/**
 * The page URLs a sitemap lists, following the sitemaps an index lists (any host: the user named it), with the
 * sitemap limits. robots.txt is not read.
 */
export async function fetchSitemapUrls(url: string, userAgent: string, opts: { timeoutMs?: number; credentials?: Credentials | null } = {}): Promise<string[]> {
    const { timeoutMs = 30_000, credentials } = opts;
    const client = credentials ? new CredentialHttpClient(credentials) : new ImpitHttpClient();
    const urls: string[] = [];
    let failure: string | null = null;
    await discoverSitemaps({
        startUrl: url,
        roots: [url],
        fetch: (u) => fetchCapped(client, u, { allow: () => true, userAgent, maxBytes: DEFAULT_SITEMAP_LIMITS.maxBytes, timeoutMs }),
        inScope: () => true,
        onSitemap: (r) => {
            if (r.url === url && (r.errorMessage !== null || r.statusCode === null || r.statusCode >= 300)) {
                failure = r.errorMessage ?? (r.statusCode === null ? 'no response' : `HTTP ${r.statusCode}`);
            }
        },
        onUrls: (_sitemap, batch) => {
            for (const u of batch) urls.push(u);
        },
        signal: new AbortController().signal,
    });
    if (failure !== null && urls.length === 0) throw new Error(`Could not read the sitemap ${url}: ${failure}`);
    return urls;
}

/** `Read 3 URLs (1 duplicate, 2 invalid lines skipped)`. */
export function describeUrlList(l: UrlList): string {
    const n = (count: number, word: string, plural = `${word}s`) => `${count.toLocaleString('en-US')} ${count === 1 ? word : plural}`;
    const skipped: string[] = [];
    if (l.duplicates > 0) skipped.push(n(l.duplicates, 'duplicate'));
    if (l.invalid > 0) skipped.push(n(l.invalid, 'invalid line'));
    let detail = skipped.length > 0 ? `${skipped.join(', ')} skipped` : '';
    if (l.overLimit > 0) {
        const over = `${l.overLimit.toLocaleString('en-US')} over the ${MAX_LIST_URLS.toLocaleString('en-US')} URL limit not read`;
        detail = detail ? `${detail}; ${over}` : over;
    }
    return `Read ${n(l.urls.length, 'URL')}${detail ? ` (${detail})` : ''}`;
}
