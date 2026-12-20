import { writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tmpFile } from '../storage/test-helpers.js';
import { startFixtureSite, type FixtureSite } from '../test-support/fixture-site.js';
import { describeUrlList, fetchSitemapUrls, listSourceKind, loadUrlList, parseUrlList } from './url-list.js';

const noStdin = async () => {
    throw new Error('stdin not expected');
};
const noFetch = async () => {
    throw new Error('fetch not expected');
};

describe('parseUrlList', () => {
    it('keeps http(s) URLs in order, skipping comments, blank lines, invalid lines and duplicates', () => {
        const text = [
            '# migration map', '', '  https://e.com/a  ', 'https://E.com/a', 'ftp://e.com/x', 'not a url',
            'http://f.com/b#frag', 'https://e.com/c', '\r',
        ].join('\n');
        expect(parseUrlList(text)).toEqual({
            urls: ['https://e.com/a', 'http://f.com/b', 'https://e.com/c'], invalid: 2, duplicates: 1, overLimit: 0,
        });
    });

    it('keeps at most max URLs and counts the rest', () => {
        expect(parseUrlList('https://e.com/1\nhttps://e.com/2\nhttps://e.com/3', 2)).toMatchObject({
            urls: ['https://e.com/1', 'https://e.com/2'], overLimit: 1,
        });
    });
});

describe('describeUrlList', () => {
    it('says how many URLs were read and what was skipped', () => {
        expect(describeUrlList({ urls: ['a'], invalid: 0, duplicates: 0, overLimit: 0 })).toBe('Read 1 URL');
        expect(describeUrlList({ urls: ['a', 'b', 'c'], invalid: 2, duplicates: 1, overLimit: 0 }))
            .toBe('Read 3 URLs (1 duplicate, 2 invalid lines skipped)');
        expect(describeUrlList({ urls: ['a'], invalid: 1, duplicates: 2, overLimit: 5 }))
            .toBe('Read 1 URL (2 duplicates, 1 invalid line skipped; 5 over the 1,000,000 URL limit not read)');
    });
});

describe('loadUrlList', () => {
    it('classifies sources', () => {
        expect(listSourceKind('-')).toBe('stdin');
        expect(listSourceKind('https://e.com/sitemap.xml')).toBe('sitemap');
        expect(listSourceKind('./urls.txt')).toBe('file');
    });

    it('reads a file, naming the source by its file name', async () => {
        const path = tmpFile();
        writeFileSync(path, 'https://e.com/a\nhttps://e.com/b\n');
        const list = await loadUrlList(path, { readStdin: noStdin, fetchSitemapUrls: noFetch });
        expect(list).toMatchObject({ urls: ['https://e.com/a', 'https://e.com/b'], source: basename(path) });
    });

    it('reports a missing file', async () => {
        await expect(loadUrlList('/nope/urls.txt', { readStdin: noStdin, fetchSitemapUrls: noFetch }))
            .rejects.toThrow('List file not found: /nope/urls.txt');
    });

    it('reads stdin', async () => {
        const list = await loadUrlList('-', { readStdin: async () => 'https://e.com/a\n', fetchSitemapUrls: noFetch });
        expect(list).toMatchObject({ urls: ['https://e.com/a'], source: 'stdin' });
    });

    it('reads a sitemap URL through the fetcher, deduplicated like a file', async () => {
        const fetched: string[] = [];
        const list = await loadUrlList('https://e.com/sitemap.xml', {
            readStdin: noStdin,
            fetchSitemapUrls: async (url) => {
                fetched.push(url);
                return ['https://e.com/a', 'https://e.com/a', 'https://e.com/b'];
            },
        });
        expect(fetched).toEqual(['https://e.com/sitemap.xml']);
        expect(list).toMatchObject({ urls: ['https://e.com/a', 'https://e.com/b'], duplicates: 1, source: 'https://e.com/sitemap.xml' });
    });
});

describe('fetchSitemapUrls', () => {
    let site: FixtureSite | undefined;
    afterEach(async () => {
        await site?.close();
        site = undefined;
    });

    it('reads the given sitemap and the sitemaps its index lists, without robots.txt', async () => {
        const table: Record<string, { headers: Record<string, string>; body: string }> = {};
        site = await startFixtureSite(table);
        const xml = (body: string) => ({ headers: { 'content-type': 'application/xml' }, body });
        table['/index.xml'] = xml(`<sitemapindex><sitemap><loc>${site.url}/a.xml</loc></sitemap></sitemapindex>`);
        table['/a.xml'] = xml(`<urlset><url><loc>https://other.test/x</loc></url><url><loc>${site.url}/y</loc></url></urlset>`);
        expect(await fetchSitemapUrls(`${site.url}/index.xml`, 'TestAgent')).toEqual(['https://other.test/x', `${site.url}/y`]);
        expect(site.requests.map((r) => r.path)).toEqual(['/index.xml', '/a.xml']);
        expect(site.requests[0]!.headers['user-agent']).toBe('TestAgent');
    });
});
