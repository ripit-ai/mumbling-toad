import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LinkInput } from '../storage/links.js';
import { Store } from '../storage/store.js';
import { tmpDir } from '../storage/test-helpers.js';
import { makeNewPage, makeSession } from '../test-support/pages.js';
import { exportChoice } from './index.js';
import { structureHtml, structureTree, type StructureNode } from './structure-html.js';

const B = 'https://e.com';
const link = (toUrl: string, over: Partial<LinkInput> = {}): LinkInput => ({
    toUrl, type: 'hyperlink', anchor: '', rel: '', nofollow: false, isInternal: true, position: 0, ...over,
});

let store: Store;
let sid: number;
beforeEach(() => {
    store = Store.open(':memory:');
    sid = makeSession(store, `${B}/`);
});
afterEach(() => store.close());
const add = (url: string, over = {}) => store.pages.upsert(sid, makeNewPage(url, over));

describe('structure export', () => {
    const html = (limits = {}) => load(structureHtml(store, sid, limits));
    /** Each row as [depth in the tree, name, URLs]. */
    const rows = ($: ReturnType<typeof load>) =>
        $('.tree .row:not(.head)').toArray().map((r) => [$(r).parents('details').length - ($(r).is('summary') ? 1 : 0), $(r).find('.name').text().trim(), $(r).find('.urls').text()]);

    it('writes the totals, the depths and the folder tree to one file', () => {
        add(`${B}/`, { crawlDepth: 0 });
        add(`${B}/blog/`);
        add(`${B}/blog/a`, { crawlDepth: 2, isIndexable: false });
        add(`${B}/blog/2026/x`, { crawlDepth: 2 });
        add(`${B}/about`);
        // These bare pages have issues of their own: keep just the one counted below.
        store.db.prepare('DELETE FROM page_issues').run();
        store.issues.replaceForPage(sid, store.urls.idOf(sid, `${B}/blog/a`)!, [{ issueId: 'response-4xx', detail: null }]);
        const path = exportChoice(store, sid, 'structure', 'e.com', tmpDir())[0]!;
        expect(path).toMatch(/e-com-[\d-]+-structure\.html$/);
        const $ = load(readFileSync(path, 'utf8'));
        expect($('.totals dd').toArray().map((e) => $(e).text())).toEqual(['5', '4', '1', '0']);
        expect($('.depths tbody tr').toArray().map((e) => [$(e).find('th').text(), $(e).find('.n').text()])).toEqual([['0', '1'], ['1', '2'], ['2', '2']]);
        expect(rows($)).toEqual([
            [0, 'https://e.com/', '5'],
            [1, 'blog/', '3'],
            [2, '2026/x', '1'],
            [2, './', '1'],
            [2, 'a', '1'],
            [1, './', '1'],
            [1, 'about', '1'],
        ]);
        expect($('.tree a').toArray().map((a) => $(a).attr('href'))).toContain(`${B}/blog/2026/x`);
    });

    it('needs no script and no request, and lets nothing from the crawl become markup', () => {
        add(`${B}/`);
        add(`${B}/x?a="><script>alert(1)</script>&b=1`);
        add(`${B}/<img src=x onerror=alert(1)>/p`);
        add('javascript:alert(1)//x');
        const $ = html();
        expect($('script, img, link, iframe').length).toBe(0);
        expect($('meta[http-equiv="Content-Security-Policy"]').attr('content')).toBe("default-src 'none'; style-src 'unsafe-inline'");
        expect($('.tree').text()).toContain('x?a="><script>alert(1)</script>&b=1');
        expect($('a').toArray().every((a) => /^https?:/.test($(a).attr('href')!))).toBe(true);
    });

    it('lists a limited number of entries per folder and says how many it left out', () => {
        for (let i = 0; i < 5; i++) add(`${B}/p${i}`);
        const $ = html({ perFolder: 3 });
        expect(rows($).map((r) => r[1])).toEqual(['https://e.com/', 'p0', 'p1', 'p2']);
        expect($('.more').text()).toBe('2 more not listed');
    });

    it('stops opening folders past its total, and at a depth no site reaches on purpose', () => {
        for (let i = 0; i < 4; i++) { add(`${B}/f${i}/a`); add(`${B}/f${i}/b`); }
        const $ = html({ rows: 6 });
        expect(rows($).filter((r) => r[0] === 1)).toHaveLength(4);
        expect($('.more').length).toBeGreaterThan(0);

        // A folder that wasn't opened and holds one page has nothing to unfold.
        add(`${B}/g/only`);
        expect(html({ rows: 1 })('.tree summary').toArray()).toHaveLength(1);
        expect(html({ rows: 3 })('.tree .row:not(summary) .name').text()).toContain('g/');

        add(`${B}/${'d/'.repeat(900)}x`);
        add(`${B}/${'d/'.repeat(900)}y`);
        expect(Math.max(...rows(html()).map((r) => r[0] as number))).toBeLessThan(40);
    });

    it('opens the main origin when a redirecting start URL leaves another', () => {
        add('http://e.com/');
        for (let i = 0; i < 20; i++) add(`${B}/p${i}`);
        const $ = html();
        expect($('.tree > details').toArray().map((d) => [$(d).find('.name').first().text(), $(d).attr('open') !== undefined])).toEqual([['https://e.com/', true], ['http://e.com/', false]]);
    });

    it('agrees with the Structure view at every level, whatever the limit', () => {
        for (const path of ['', 'a/', 'a/b/c', 'a/b/d?q=/x/y', 'a?z/z', 'a-b/x', 'a//x', 'A/x', 'a/b', '%F0%9F%90%B8/x/y', 'z/1', 'z/2', 'z/3', 'z/4']) add(`${B}/${path}`);
        add('https://e.com:8443/x');
        for (const limit of [2, 50]) {
            const tree = structureTree(store.structure.inOrder(sid), limit);
            const compare = (folder: string | null, node: StructureNode) => {
                const { entries, total } = store.structure.children(sid, folder, limit);
                expect(node.children.map((c) => c.entry)).toEqual(entries);
                expect(node.total).toBe(total);
                for (const child of node.children) if (child.entry.isFolder) compare(child.entry.url, child);
            };
            compare(null, tree);
        }
    });

    it('handles a session without pages', () => {
        expect(html()('.tree').text()).toContain('No pages');
    });
});

describe('link graph export', () => {
    const read = () => {
        const xml = readFileSync(exportChoice(store, sid, 'graphml', 'e.com', tmpDir())[0]!, 'utf8');
        const $ = load(xml, { xml: true });
        const keys = new Map($('key').toArray().map((k) => [$(k).attr('id'), $(k).attr('attr.name')!]));
        const data = (el: Parameters<typeof $>[0]) =>
            Object.fromEntries($(el).children('data').toArray().map((d) => [keys.get($(d).attr('key')), $(d).text()]));
        const nodes = new Map($('node').toArray().map((n) => [$(n).attr('id'), data(n)]));
        const edges = $('edge').toArray().map((e) => ({
            from: nodes.get($(e).attr('source'))?.['url'], to: nodes.get($(e).attr('target'))?.['url'], ...data(e),
        }));
        return { xml, nodes: [...nodes.values()], edges };
    };

    it('writes a node per crawled URL and an edge per pair of linked pages', () => {
        add(`${B}/`, { title: 'Home', crawlDepth: 0 });
        add(`${B}/a`, { title: 'A', isIndexable: false, statusCode: 404 });
        add(`${B}/old`, { statusCode: 301, fetchStatus: 'redirect' });
        store.links.replaceFrom(sid, `${B}/`, [
            link(`${B}/a`), link(`${B}/a`, { nofollow: true }),
            link(`${B}/old`, { nofollow: true }),
            link(`${B}/never-crawled`), link(`${B}/`), link('https://x.com/', { isInternal: false }),
            link(`${B}/a`, { type: 'canonical' }),
        ]);
        store.links.replaceFrom(sid, `${B}/old`, [link(`${B}/a`, { type: 'redirect' })]);
        const { nodes, edges } = read();
        expect(nodes).toEqual([
            { label: '/', url: `${B}/`, title: 'Home', status: '200', depth: '0', indexable: 'true' },
            { label: '/a', url: `${B}/a`, title: 'A', status: '404', depth: '1', indexable: 'false' },
            { label: '/old', url: `${B}/old`, title: 't', status: '301', depth: '1', indexable: 'true' },
        ]);
        expect(edges).toEqual([
            { from: `${B}/`, to: `${B}/a`, type: 'hyperlink', weight: '2', nofollow: 'false' },
            { from: `${B}/`, to: `${B}/old`, type: 'hyperlink', weight: '1', nofollow: 'true' },
            { from: `${B}/old`, to: `${B}/a`, type: 'redirect', weight: '1', nofollow: 'false' },
        ]);
    });

    it('escapes values and drops characters XML cannot hold', () => {
        add(`${B}/?a=1&b=<2>`, { title: 'A\u0000\u0008 & "B" <i>\u{1F438}' });
        const { xml, nodes } = read();
        expect(nodes[0]).toMatchObject({ url: `${B}/?a=1&b=<2>`, title: 'A & "B" <i>\u{1F438}' });
        expect(xml).not.toContain('\u0000');
        expect(xml).not.toContain('<i>');
    });

    it('reads large graphs in batches without losing or repeating an edge', () => {
        store.db.exec('BEGIN');
        for (let i = 0; i < 2500; i++) add(`${B}/p${i}`);
        for (let i = 0; i < 2500; i++) store.links.replaceFrom(sid, `${B}/p${i}`, [link(`${B}/p${(i + 1) % 2500}`)]);
        store.db.exec('COMMIT');
        const { nodes, edges } = read();
        expect(nodes).toHaveLength(2500);
        expect(new Set(edges.map((e) => `${e.from} ${e.to}`)).size).toBe(2500);
        expect(edges).toHaveLength(2500);
    });
});
