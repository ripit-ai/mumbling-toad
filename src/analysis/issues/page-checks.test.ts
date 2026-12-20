import { describe, expect, it } from 'vitest';
import { emptyDirectiveSet } from '../../crawler/robots-directives.js';
import { NO_AUDIT_FIELDS } from '../../crawler/types.js';
import { makeNewPage } from '../../test-support/pages.js';
import { canonicalTarget } from './canonicals.js';
import { ISSUE_BY_ID, runPageChecks } from './registry.js';
import type { CheckPage } from './types.js';

const p = (o: Partial<CheckPage> = {}): CheckPage => ({ ...makeNewPage('https://e.com/a'), ...o });
const hit = (id: string, page: CheckPage): string | null | false => {
    const h = runPageChecks(page).find((x) => x.issueId === id);
    return h ? h.detail : false;
};

type Row = [string, Partial<CheckPage>, string | null | false];

const SECURE_HEADERS = { hsts: true, csp: true, xContentTypeOptions: true, xFrameOptions: true, referrerPolicy: true };

describe('response checks', () => {
    it.each<Row>([
        ['response-blocked-robots', { fetchStatus: 'blocked-robots', statusCode: null }, null],
        ['response-blocked-robots', {}, false],
        ['response-no-response', { fetchStatus: 'network-error', statusCode: null, errorMessage: 'ECONNRESET' }, 'ECONNRESET'],
        ['response-no-response', { fetchStatus: 'render-error', statusCode: null, errorMessage: null }, null],
        ['response-no-response', { fetchStatus: 'network-error', statusCode: null, errorMessage: 'x'.repeat(200) }, 'x'.repeat(120)],
        ['response-no-response', {}, false],
        ['response-3xx', { statusCode: 301, fetchStatus: 'redirect', redirectUrl: 'https://e.com/b' }, '301 → https://e.com/b'],
        ['response-3xx', { statusCode: 304, fetchStatus: 'redirect', redirectUrl: null }, '304 → (no target)'],
        ['response-3xx', { statusCode: 200 }, false],
        ['response-4xx', { statusCode: 404, fetchStatus: 'http-error' }, '404'],
        ['response-4xx', { statusCode: 500, fetchStatus: 'http-error' }, false],
        ['response-5xx', { statusCode: 503, fetchStatus: 'http-error' }, '503'],
        ['response-5xx', { statusCode: 404, fetchStatus: 'http-error' }, false],
        ['response-5xx', { statusCode: null, fetchStatus: 'network-error' }, false],
    ])('%s %j → %j', (id, o, expected) => {
        expect(hit(id, p(o))).toBe(expected);
    });
});

describe('canonical checks', () => {
    it.each<Row>([
        ['canonical-missing', { canonicals: [], canonicalHeader: null }, null],
        ['canonical-missing', { canonicals: null }, false],
        ['canonical-missing', { canonicals: [], canonicalHeader: 'https://e.com/a' }, false],
        ['canonical-missing', { canonicals: [], fetchStatus: 'redirect', statusCode: 301 }, false],
        ['canonical-self', { canonicals: ['/a'] }, null],
        ['canonical-self', { canonicals: ['/b'] }, false],
        ['canonical-canonicalised', { canonicals: ['/b'] }, 'https://e.com/b'],
        ['canonical-canonicalised', { canonicals: ['/a'] }, false],
        ['canonical-canonicalised', { canonicals: [], canonicalHeader: 'https://e.com/h' }, 'https://e.com/h'],
        ['canonical-multiple-conflicting', { canonicals: ['/a', '/b'] }, '2 canonicals'],
        ['canonical-multiple-conflicting', { canonicals: ['/a', 'https://e.com/a'] }, false],
        ['canonical-multiple-conflicting', { canonicals: ['/a'], canonicalHeader: 'https://e.com/z' }, '2 canonicals'],
        ['canonical-relative', { canonicals: ['/a'] }, '/a'],
        ['canonical-relative', { canonicals: ['HTTPS://e.com/a'] }, false],
        ['canonical-outside-head', { canonicalOutsideHead: true }, null],
        ['canonical-outside-head', { canonicalOutsideHead: false }, false],
        ['canonical-header', { canonicalHeader: 'https://e.com/a' }, 'https://e.com/a'],
        ['canonical-header', { canonicalHeader: null }, false],
        ['canonical-header-mismatch', { canonicals: ['/a'], canonicalHeader: 'https://e.com/z' }, 'https://e.com/z'],
        ['canonical-header-mismatch', { canonicals: ['/a'], canonicalHeader: 'https://e.com/a' }, false],
        ['canonical-header-mismatch', { canonicals: [], canonicalHeader: 'https://e.com/z' }, false],
    ])('%s %j → %j', (id, o, expected) => {
        expect(hit(id, p(o))).toBe(expected);
    });

    it('resolves the canonical target from the first HTML canonical, then the header, then the stored canonical', () => {
        expect(canonicalTarget(p({ canonicals: ['/b', '/c'], canonicalHeader: 'https://e.com/h' }))).toBe('https://e.com/b');
        expect(canonicalTarget(p({ canonicals: [], canonicalHeader: 'https://e.com/h' }))).toBe('https://e.com/h');
        expect(canonicalTarget(p({ canonicals: null, canonical: '/old' }))).toBe('https://e.com/old');
        expect(canonicalTarget(p({ canonicals: null, canonical: '' }))).toBeNull();
        expect(canonicalTarget(p({ canonicals: ['mailto:x@e.com'] }))).toBeNull();
    });
});

describe('directive checks', () => {
    const all = (o: Partial<ReturnType<typeof emptyDirectiveSet>>) => ({ directives: { all: { ...emptyDirectiveSet(), ...o } } });
    it.each<Row>([
        ['directive-noindex', { directives: { all: { ...emptyDirectiveSet(), noindex: true } } }, null],
        ['directive-noindex', { directives: { all: emptyDirectiveSet(), googlebot: { ...emptyDirectiveSet(), noindex: true } } }, false],
        ['directive-noindex', { directives: null }, false],
        ['directive-nofollow', all({ nofollow: true }), null],
        ['directive-none', all({ none: true }), null],
        ['directive-nosnippet', all({ nosnippet: true }), null],
        ['directive-noarchive', all({ noarchive: true }), null],
        ['directive-noimageindex', all({ noimageindex: true }), null],
        ['directive-unavailable-after', all({ unavailableAfter: '2027-01-01' }), '2027-01-01'],
        ['directive-unavailable-after', all({}), false],
        ['directive-noindex-header-only', { indexabilityReasons: ['X-Robots-Tag noindex'] }, null],
        ['directive-noindex-header-only', { indexabilityReasons: ['noindex meta tag', 'X-Robots-Tag noindex'] }, false],
        ['directive-noindex-header-only', { indexabilityReasons: [] }, false],
    ])('%s %j → %j', (id, o, expected) => {
        expect(hit(id, p(o))).toBe(expected);
    });
});

describe('URL checks', () => {
    it.each<Row>([
        ['url-uppercase', { url: 'https://e.com/Page' }, null],
        ['url-uppercase', { url: 'https://E.COM/page' }, false],
        ['url-uppercase', { url: 'https://e.com/About' }, null],
        ['url-uppercase', { url: 'https://e.com/caf%C3%A9' }, false],
        ['url-uppercase', { url: 'https://e.com/café' }, false],
        ['url-uppercase', { url: 'https://e.com/a%2Fb' }, false],
        ['url-uppercase', { url: 'https://e.com/a%2FB' }, null],
        ['url-underscores', { url: 'https://e.com/a_b' }, null],
        ['url-underscores', { url: 'https://e.com/a?x_y=1' }, false],
        ['url-non-ascii', { url: 'https://e.com/caf%C3%A9' }, null],
        ['url-non-ascii', { url: 'https://xn--caf-dma.com/' }, null],
        ['url-non-ascii', { url: 'https://e.com/a%20b' }, false],
        ['url-multiple-slashes', { url: 'https://e.com/a//b' }, null],
        ['url-multiple-slashes', { url: 'https://e.com/a/b' }, false],
        ['url-repetitive-path', { url: 'https://e.com/blog/x/Blog/' }, 'blog'],
        ['url-repetitive-path', { url: 'https://e.com/a//b/' }, false],
        ['url-parameters', { url: 'https://e.com/a?x=1' }, null],
        ['url-parameters', { url: 'https://e.com/a' }, false],
        ['url-spaces', { url: 'https://e.com/a%20b' }, null],
        ['url-spaces', { url: 'https://e.com/a+b' }, null],
        ['url-spaces', { url: 'https://e.com/a b' }, null],
        ['url-spaces', { url: 'https://e.com/a?q=a%20b' }, false],
        ['url-spaces', { url: 'https://e.com/a?q=a+b' }, false],
        ['url-spaces', { url: 'https://e.com/a' }, false],
        ['url-too-long', { url: 'https://e.com/' + 'a'.repeat(110) }, '124 chars'],
        ['url-too-long', { url: 'https://e.com/' + 'a'.repeat(101) }, false],
        ['url-internal-search', { url: 'https://e.com/?s=shoes' }, null],
        ['url-internal-search', { url: 'https://e.com/Search/shoes' }, null],
        ['url-internal-search', { url: 'https://e.com/searching' }, false],
        ['url-uppercase', { url: 'not a url' }, false],
        ['url-uppercase', { url: 'https://e.com/Page', fetchStatus: 'network-error', statusCode: null }, null],
    ])('%s %j → %j', (id, o, expected) => {
        expect(hit(id, p(o))).toBe(expected);
    });
});

describe('security checks', () => {
    it.each<Row>([
        ['security-http-url', { url: 'http://e.com/' }, null],
        ['security-http-url', { url: 'https://e.com/' }, false],
        ['security-http-url', { url: 'http://e.com/', fetchStatus: 'redirect', statusCode: 301 }, false],
        ['security-mixed-content', { mixedContent: { count: 3, urls: [] } }, '3 resources'],
        ['security-mixed-content', { url: 'http://e.com/', mixedContent: { count: 3, urls: [] } }, false],
        ['security-mixed-content', { mixedContent: { count: 0, urls: [] } }, false],
        ['security-mixed-content', { mixedContent: { count: 1, urls: [] } }, '1 resource'],
        ['security-form-on-http', { url: 'http://e.com/', insecureFormCount: 2 }, '2 forms'],
        ['security-form-to-http', { url: 'http://e.com/', insecureFormCount: 2 }, false],
        ['security-form-to-http', { insecureFormCount: 1 }, '1 form'],
        ['security-unsafe-blank', { unsafeBlankCount: 4 }, '4 links'],
        ['security-unsafe-blank', { unsafeBlankCount: 0 }, false],
        ['security-unsafe-blank', { unsafeBlankCount: 1 }, '1 link'],
        ['security-protocol-relative', { protocolRelativeCount: 5 }, '5 URLs'],
        ['security-protocol-relative', { protocolRelativeCount: 1 }, '1 URL'],
        ['security-missing-hsts', { security: { ...SECURE_HEADERS, hsts: false } }, null],
        [
            'security-missing-hsts',
            { url: 'http://e.com/', security: { hsts: false, csp: true, xContentTypeOptions: true, xFrameOptions: true, referrerPolicy: true } },
            false,
        ],
        ['security-missing-csp', { security: { ...SECURE_HEADERS, csp: false } }, null],
        ['security-missing-csp', { security: SECURE_HEADERS }, false],
        ['security-missing-x-content-type-options', { security: { ...SECURE_HEADERS, xContentTypeOptions: false } }, null],
        ['security-missing-x-frame-options', { security: { ...SECURE_HEADERS, xFrameOptions: false } }, null],
        ['security-missing-referrer-policy', { security: { ...SECURE_HEADERS, referrerPolicy: false } }, null],
    ])('%s %j → %j', (id, o, expected) => {
        expect(hit(id, p(o))).toBe(expected);
    });
});

describe('depth check', () => {
    it.each<Row>([
        ['arch-depth', { crawlDepth: 6 }, 'depth 6'],
        ['arch-depth', { crawlDepth: 5 }, false],
        ['arch-depth', { crawlDepth: 6, fetchStatus: 'http-error', statusCode: 404 }, false],
    ])('%s %j → %j', (id, o, expected) => {
        expect(hit(id, p(o))).toBe(expected);
    });
});

describe('old rows and analysis-scope definitions', () => {
    it('raises no canonical, security or directive issue when the audit fields were not measured', () => {
        const ids = runPageChecks(p({ ...NO_AUDIT_FIELDS, url: 'https://e.com/a' })).map((h) => h.issueId);
        expect(ids.filter((id) => /^(canonical|security|directive)-/.test(id))).toEqual([]);
    });

    it('raises canonical-self from the legacy canonical column on old rows, and nothing that needs the new columns', () => {
        const ids = runPageChecks(p({ ...NO_AUDIT_FIELDS, url: 'https://e.com/a', canonical: '/a' })).map((h) => h.issueId);
        expect(ids.filter((id) => id.startsWith('canonical-'))).toEqual(['canonical-self']);
    });

    it.each([
        ['response-redirect-chain', 'response', 'warning', 'medium'],
        ['response-redirect-loop', 'response', 'issue', 'high'],
        ['response-redirect-non-indexable', 'response', 'warning', 'medium'],
        ['links-to-broken', 'links', 'issue', 'high'],
        ['links-to-redirect', 'links', 'warning', 'low'],
        ['canonical-target-non-indexable', 'canonicals', 'issue', 'high'],
        ['canonical-chain', 'canonicals', 'warning', 'medium'],
        ['canonical-unlinked', 'canonicals', 'warning', 'low'],
        ['arch-single-inlink', 'architecture', 'opportunity', 'low'],
        ['arch-orphan', 'architecture', 'warning', 'medium'],
    ])('declares %s as an analysis-scope %s %s/%s', (id, category, type, priority) => {
        const def = ISSUE_BY_ID.get(id);
        expect(def).toMatchObject({ id, category, type, priority, scope: 'analysis' });
        expect(def?.check).toBeUndefined();
    });
});

describe('content checks', () => {
    it.each<Row>([
        ['content-low', { wordCount: 142 }, '142 words'],
        ['content-low', { wordCount: 200 }, false],
        ['content-low', { wordCount: 50, isIndexable: false }, false],
        ['content-low', { wordCount: 50, statusCode: 404, fetchStatus: 'http-error' }, false],
        ['content-lorem-ipsum', { loremIpsum: true }, null],
        ['content-lorem-ipsum', { loremIpsum: false }, false],
        ['content-lorem-ipsum', { loremIpsum: null }, false],
        ['content-soft-404', { title: 'Page not found' }, 'title: Page not found'],
        ['content-soft-404', { title: 'Shop', h1: "Sorry, this page doesn't exist" }, "H1: Sorry, this page doesn't exist"],
        ['content-soft-404', { title: 'Error 404' }, 'title: Error 404'],
        ['content-soft-404', { title: 'Page not found', statusCode: 404, fetchStatus: 'http-error' }, false],
        ['content-soft-404', { title: 'Lost and found' }, false],
    ])('%s %j → %j', (id, o, expected) => {
        expect(hit(id, p({ wordCount: 500, ...o }))).toBe(expected);
    });
});

describe('social checks', () => {
    const FULL = {
        ogTitle: 'T', ogDescription: 'D', ogImage: 'https://e.com/i.png', ogUrl: 'https://e.com/a', ogType: 'website',
        twitterCard: 'summary', twitterTitle: '', twitterDescription: '', twitterImage: '',
    };
    const social = (o: Partial<typeof FULL> = {}) => ({ social: { ...FULL, ...o } });

    it.each<Row>([
        ['social-og-title-missing', social({ ogTitle: '' }), null],
        ['social-og-description-missing', social({ ogDescription: '' }), null],
        ['social-og-image-missing', social({ ogImage: '' }), null],
        ['social-og-url-missing', social({ ogUrl: '' }), null],
        ['social-twitter-card-missing', social({ twitterCard: '' }), null],
        ['social-twitter-card-invalid', social({ twitterCard: 'large' }), 'large'],
        ['social-twitter-card-invalid', social({ twitterCard: 'summary_large_image' }), false],
        ['social-og-url-mismatch', social({ ogUrl: 'https://e.com/other' }), 'https://e.com/other'],
        ['social-og-url-mismatch', social({ ogUrl: 'https://e.com/a#top' }), false],
        ['social-og-url-mismatch', { ...social({ ogUrl: 'https://e.com/canon' }), canonical: 'https://e.com/canon' }, false],
        ['social-og-url-mismatch', { ...social(), canonical: 'https://e.com/canon' }, 'https://e.com/a'],
        ['social-og-url-mismatch', { ...social({ ogUrl: 'https://e.com/canon' }), canonical: '/canon', canonicals: ['/canon'] }, false],
        ['social-og-url-mismatch', { ...social({ ogUrl: 'https://e.com/canon' }), canonical: '//e.com/canon', canonicals: ['//e.com/canon'] }, false],
        ['social-og-url-mismatch', { ...social({ ogUrl: 'https://e.com/a' }), canonical: '/canon', canonicals: ['/canon'] }, 'https://e.com/a'],
        ['social-og-title-missing', social(), false],
        ['social-og-title-missing', { ...social({ ogTitle: '' }), isIndexable: false }, false],
        ['social-og-title-missing', { ...social({ ogTitle: '' }), fetchStatus: 'http-error', statusCode: 404 }, false],
        ['social-og-title-missing', { social: null }, false],
    ])('%s on %j → %j', (id, page, expected) => {
        expect(hit(id, p(page))).toBe(expected);
    });

    it('files them under Social', () => {
        expect(ISSUE_BY_ID.get('social-og-image-missing')).toMatchObject({ category: 'social', type: 'opportunity', priority: 'medium' });
        expect(ISSUE_BY_ID.get('social-og-url-mismatch')).toMatchObject({ type: 'warning', priority: 'low' });
    });
});

describe('uncrawlable link check', () => {
    it.each<Row>([
        ['links-uncrawlable', { uncrawlableLinks: { count: 3, samples: [] } }, '3 uncrawlable links'],
        ['links-uncrawlable', { uncrawlableLinks: { count: 1, samples: [] } }, '1 uncrawlable link'],
        ['links-uncrawlable', { uncrawlableLinks: { count: 0, samples: [] } }, false],
        ['links-uncrawlable', { uncrawlableLinks: null }, false],
        ['links-uncrawlable', { uncrawlableLinks: { count: 2, samples: [] }, fetchStatus: 'http-error', statusCode: 500 }, false],
    ])('%s on %j → %j', (id, page, expected) => {
        expect(hit(id, p(page))).toBe(expected);
    });

    it('is a medium links warning', () => {
        expect(ISSUE_BY_ID.get('links-uncrawlable')).toMatchObject({ category: 'links', type: 'warning', priority: 'medium', scope: 'page' });
    });
});

describe('hreflang page checks', () => {
    const e = (code: string, url: string) => ({ code, url, source: 'html' as const });
    const SELF = 'https://e.com/a';
    it.each<Row>([
        ['hreflang-invalid-code', { hreflang: [e('en', SELF), e('en_GB', 'https://e.com/gb'), e('eng', 'https://e.com/x')] }, 'en_GB, eng'],
        ['hreflang-invalid-code', { hreflang: [e('en', SELF), e('x-default', SELF)] }, false],
        ['hreflang-missing-self', { hreflang: [e('fr', 'https://e.com/fr')] }, null],
        ['hreflang-missing-self', { hreflang: [e('en', 'https://e.com/a#x'), e('fr', 'https://e.com/fr')] }, false],
        ['hreflang-missing-x-default', { hreflang: [e('en', SELF)] }, null],
        ['hreflang-missing-x-default', { hreflang: [e('en', SELF), e('X-DEFAULT', SELF)] }, false],
        ['hreflang-multiple-urls', { hreflang: [e('en', SELF), e('EN', 'https://e.com/b'), e('fr', 'https://e.com/fr'), e('fr', 'https://e.com/fr')] }, 'en'],
        ['hreflang-missing-self', { hreflang: [] }, false],
        ['hreflang-missing-self', { hreflang: null }, false],
        ['hreflang-missing-self', { hreflang: [e('fr', 'https://e.com/fr')], fetchStatus: 'http-error', statusCode: 404 }, false],
    ])('%s on %j → %j', (id, page, expected) => {
        expect(hit(id, p(page))).toBe(expected);
    });

    it('files them under Hreflang', () => {
        expect(ISSUE_BY_ID.get('hreflang-invalid-code')).toMatchObject({ category: 'hreflang', type: 'issue', priority: 'high', scope: 'page' });
    });
});

describe('structured data checks', () => {
    const sd = (o: Partial<{ types: string[]; jsonLdBlocks: number; errors: string[]; microdata: number }> = {}) =>
        ({ structured: { types: [], jsonLdBlocks: 0, errors: [], microdata: 0, ...o } });
    it.each<Row>([
        ['structured-parse-error', sd({ jsonLdBlocks: 2, errors: ['block 1: Unexpected token }', 'block 2: no @type'] }), 'block 1: Unexpected token }'],
        ['structured-parse-error', sd({ jsonLdBlocks: 1, errors: ['block 1: no @type'] }), false],
        ['structured-parse-error', sd({ jsonLdBlocks: 1, errors: ['block 1: over 1 MB'] }), false],
        ['structured-missing-type', sd({ jsonLdBlocks: 1, errors: ['block 1: no @type'] }), 'block 1: no @type'],
        ['structured-none', sd(), null],
        ['structured-none', sd({ microdata: 1, types: ['Recipe'] }), false],
        ['structured-none', { ...sd(), isIndexable: false }, false],
        ['structured-none', { structured: null }, false],
        ['structured-parse-error', { ...sd({ errors: ['block 1: x'] }), fetchStatus: 'http-error', statusCode: 500 }, false],
    ])('%s on %j → %j', (id, page, expected) => {
        expect(hit(id, p(page))).toBe(expected);
    });

    it('files them under Structured data', () => {
        expect(ISSUE_BY_ID.get('structured-parse-error')).toMatchObject({ category: 'structured', type: 'issue', priority: 'medium' });
    });
});

describe('performance checks', () => {
    const MB = 1024 * 1024;
    it.each<Row>([
        ['performance-slow-response', { ttfbMs: 1001 }, '1001 ms'],
        ['performance-slow-response', { ttfbMs: 1000 }, false],
        ['performance-slow-response', { ttfbMs: null }, false],
        ['performance-slow-response', { ttfbMs: 2000, statusCode: 301, fetchStatus: 'redirect' }, '2000 ms'],
        ['performance-slow-response', { ttfbMs: 2000, statusCode: 503, fetchStatus: 'http-error' }, false],
        ['performance-large-html', { htmlBytes: 3.5 * MB }, '3.5 MB'],
        ['performance-large-html', { htmlBytes: 2 * MB }, false],
        ['performance-large-html', { htmlBytes: null }, false],
        ['performance-large-html', { htmlBytes: 3 * MB, statusCode: 404, fetchStatus: 'http-error' }, false],
        ['performance-large-html', { htmlBytes: 3 * MB, fetchStatus: 'render-error' }, '3.0 MB'],
    ])('%s on %j → %j', (id, page, expected) => {
        expect(hit(id, p(page))).toBe(expected);
    });

    it.each(['performance-slow-response', 'performance-large-html'])('%s is a warning, so it never fails a build', (id) => {
        expect(ISSUE_BY_ID.get(id)).toMatchObject({ category: 'performance', type: 'warning', priority: 'medium', scope: 'page' });
    });
});
