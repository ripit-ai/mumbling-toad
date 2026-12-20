import { describe, expect, it } from 'vitest';
import { authForCrawl, LIST_SITE, siteOf, siteOfSession } from './site.js';

const auth = { headers: { A: 'a' } };
describe('authForCrawl', () => {
    it.each([
        ['the first crawl', null, 'https://a.com/', false, false, false],
        ['the same host', 'a.com', 'http://a.com:8080/x', false, false, false],
        ['its www twin', 'a.com', 'https://www.a.com/', false, false, false],
        ['another host', 'a.com', 'https://b.com/', false, false, true],
        ['a subdomain', 'a.com', 'https://x.a.com/', false, false, true],
        ['another host, even with hosts', 'a.com', 'https://b.com/', false, true, true],
        ['a list that names hosts', 'a.com', 'https://b.com/', true, true, false],
        ['a later list without hosts', 'a.com', 'https://a.com/', true, false, true],
        ['a site after a list', LIST_SITE, 'https://a.com/', false, true, true],
        ['another list after a list', LIST_SITE, 'https://a.com/', true, true, false],
        // Resolving them then says what is missing.
        ['a first list without hosts', null, 'https://a.com/', true, false, false],
    ])('%s', (_name, boundTo, startUrl, isList, hasHosts, dropped) => {
        expect(authForCrawl({ auth, boundTo, startUrl, isList, hasHosts })).toEqual({ auth: dropped ? null : auth, dropped });
    });
    it('has nothing to drop without credentials', () => {
        expect(authForCrawl({ auth: null, boundTo: 'a.com', startUrl: 'https://b.com/', isList: false, hasHosts: false })).toEqual({ auth: null, dropped: false });
    });
    it('names a site by its host', () => {
        expect(siteOf('https://WWW.A.com.:8443/x')).toBe('www.a.com');
    });
    it('ties a list session to no site', () => {
        expect(siteOfSession({ mode: 'list', startUrl: 'https://a.com/' })).toBe(LIST_SITE);
        expect(siteOfSession({ mode: 'spider', startUrl: 'https://a.com/' })).toBe('a.com');
    });
});
