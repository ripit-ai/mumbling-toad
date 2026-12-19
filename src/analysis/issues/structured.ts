import type { StructuredData } from '../../crawler/types.js';
import { isHtmlOk, type CheckPage, type IssueDef } from './types.js';

const data = (p: CheckPage): StructuredData | null => (isHtmlOk(p) && p.structured ? p.structured : null);
const NO_TYPE = /: no @type$/;
const TOO_BIG = /: over 1 MB$/;

const base = { category: 'structured', scope: 'page' } as const;

export const STRUCTURED_ISSUES: IssueDef[] = [
    {
        ...base,
        id: 'structured-parse-error',
        type: 'issue',
        priority: 'medium',
        title: 'Structured data parse error',
        description: "A JSON-LD block isn't valid JSON, so search engines ignore all of it.",
        howToFix: 'Fix the JSON (trailing commas, unescaped quotes); check it with Google\'s Rich Results Test.',
        check: (p) => {
            const first = data(p)?.errors.find((e) => !NO_TYPE.test(e) && !TOO_BIG.test(e));
            return first ?? false;
        },
    },
    {
        ...base,
        id: 'structured-missing-type',
        type: 'warning',
        priority: 'low',
        title: 'Structured data without @type',
        description: 'A JSON-LD block parses but declares no @type, so it describes nothing search engines can use.',
        howToFix: 'Add an @type (Article, Product, Organization…) to the block.',
        check: (p) => data(p)?.errors.find((e) => NO_TYPE.test(e)) ?? false,
    },
    {
        ...base,
        id: 'structured-none',
        type: 'opportunity',
        priority: 'low',
        title: 'No structured data',
        description: 'The page has no JSON-LD or Microdata, so it can\'t get rich results.',
        howToFix: 'Add JSON-LD for what the page is (Article, Product, BreadcrumbList…).',
        check: (p) => {
            const d = data(p);
            return d !== null && p.isIndexable && d.jsonLdBlocks === 0 && d.microdata === 0 && null;
        },
    },
];
