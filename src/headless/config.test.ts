import { describe, expect, it } from 'vitest';
import { UsageError } from '../sessions/launch.js';
import { parseConfig } from './config.js';

describe('parseConfig', () => {
    it('accepts any valid subset of the crawl options', () => {
        expect(parseConfig(JSON.stringify({
            maxPages: 500, maxDepth: 0, respectRobotsTxt: false, include: ['/blog/'], crawlScope: 'domain', screenshots: 'viewport',
            viewport: { preset: 'custom', width: 800, height: 600 }, userAgent: 'Bot/1.0',
        }))).toEqual({
            maxPages: 500, maxDepth: 0, respectRobotsTxt: false, include: ['/blog/'], crawlScope: 'domain', screenshots: 'viewport',
            viewport: { preset: 'custom', width: 800, height: 600 }, userAgent: 'Bot/1.0',
        });
        expect(parseConfig('{}')).toEqual({});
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
        ['{"crawlScope": "everything"}', /"crawlScope" must be one of subdomain, domain/],
        ['{"include": "/blog/"}', /"include" must be a list of strings/],
        ['{"exclude": ["("]}', /"exclude" pattern "\(":/],
        ['{"viewport": {"preset": "custom", "width": 0, "height": 600}}', /"viewport"/],
        ['{"userAgent": ""}', /"userAgent" must be a non-empty string/],
    ])('refuses %s', (json, message) => {
        expect(() => parseConfig(json)).toThrow(UsageError);
        expect(() => parseConfig(json)).toThrow(message);
    });
});
