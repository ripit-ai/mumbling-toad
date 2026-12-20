import { describe, expect, it } from 'vitest';
import { UsageError } from '../sessions/launch.js';
import { parseConfig } from './parse.js';

describe('parseConfig', () => {
    it('accepts any valid subset of the crawl options', () => {
        expect(parseConfig(JSON.stringify({
            maxPages: 500, maxDepth: 0, respectRobotsTxt: false, include: ['/blog/'], crawlScope: 'domain', screenshots: 'viewport',
            viewport: { preset: 'custom', width: 800, height: 600 }, userAgent: 'Bot/1.0',
        }), 'client.json')).toEqual({
            maxPages: 500, maxDepth: 0, respectRobotsTxt: false, include: ['/blog/'], crawlScope: 'domain', screenshots: 'viewport',
            viewport: { preset: 'custom', width: 800, height: 600 }, userAgent: 'Bot/1.0',
        });
        expect(parseConfig('{}', 'client.json')).toEqual({});
        expect(parseConfig('{"customSearch": ["GTM: contains gtm.js"], "customExtraction": ["Price: text .price"]}', 'client.json'))
            .toEqual({ customSearch: ['GTM: contains gtm.js'], customExtraction: ['Price: text .price'] });
    });

    it.each([
        ['not json', /not valid JSON/],
        ['[]', /must be a JSON object/],
        ['{"maxPagez": 1}', /unknown option "maxPagez"/],
        ['{"maxPages": "10"}', /"maxPages" must be a whole number/],
        ['{"maxPages": 0}', /"maxPages" must be at least 1/],
        ['{"maxConcurrency": 51}', /"maxConcurrency" must be between 1 and 50/],
        ['{"renderWaitMs": 70000}', /"renderWaitMs" must be between 0 and 60000/],
        ['{"respectRobotsTxt": "yes"}', /"respectRobotsTxt" must be true or false/],
        ['{"autoThrottle": 1}', /"autoThrottle" must be true or false/],
        ['{"crawlScope": "everything"}', /"crawlScope" must be one of subdomain, domain/],
        ['{"include": "/blog/"}', /"include" must be a list of strings/],
        ['{"spellingIgnore": "acme"}', /"spellingIgnore" must be a list of strings/],
        ['{"spellingIgnore": ["acme", "42"]}', /"spellingIgnore" entry 2: .*letter/],
        ['{"exclude": ["("]}', /"exclude" pattern "\(":/],
        ['{"viewport": {"preset": "custom", "width": 0, "height": 600}}', /"viewport"/],
        ['{"userAgent": ""}', /"userAgent" must be a non-empty string/],
        ['{"customSearch": ["GTM contains x"]}', /"customSearch" entry 1: Start with a name/],
        ['{"customExtraction": ["P: text .p", "Q: grab x"]}', /"customExtraction" entry 2: Use text, html, attr, count or regex/],
        ['{"customSearch": ["P: contains x"], "customExtraction": ["P: text .p"]}', /Two custom rules are named "P"/],
    ])('refuses %s', (json, message) => {
        expect(() => parseConfig(json, 'client.json')).toThrow(UsageError);
        expect(() => parseConfig(json, 'client.json')).toThrow(message);
    });

    it('starts messages with the source', () => {
        expect(() => parseConfig('{"maxPages": 0}', 'client.json')).toThrow('client.json: "maxPages" must be at least 1');
    });

    it('accepts a file that starts with a byte order mark', () => {
        expect(parseConfig('\ufeff{"maxPages": 5}', 'client.json')).toEqual({ maxPages: 5 });
    });

    it('limits the window to 4000 px a side, as Options does', () => {
        const viewport = (width: number) => JSON.stringify({ viewport: { preset: 'custom', width, height: 600 } });
        expect(parseConfig(viewport(4000), 'client.json').viewport?.width).toBe(4000);
        expect(() => parseConfig(viewport(4001), 'client.json')).toThrow(/"viewport"/);
    });
});
