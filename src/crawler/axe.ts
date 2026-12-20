/** Running axe-core in a rendered page. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext, Page } from 'playwright';
import { AXE_RULES } from '../analysis/issues/axe-rules.js';
import { ACCESSIBILITY_SAMPLES, sampleOf } from './extractors/accessibility.js';
import type { AccessibilityResult } from './types.js';

/** Read when a crawl first needs it. */
let source: string | undefined;
const axeSource = (): string => (source ??= readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8'));

const AXE_OPTIONS = {
    runOnly: { type: 'rule', values: AXE_RULES.map((r) => r.id) },
    resultTypes: ['violations'],
    // Frames are usually someone else's page. Without this axe also waits for them to answer.
    iframes: false,
    selectors: false,
    // By default axe also downloads the page's stylesheets again.
    preload: { assets: ['media'], timeout: 3000 },
};

/**
 * What axe-core finds in `page`. It runs in an isolated world: it sees the DOM, but the page's scripts can't see or
 * break it, and the page's Content-Security-Policy doesn't apply.
 */
export async function runAxe(context: BrowserContext, page: Page): Promise<AccessibilityResult> {
    const session = await context.newCDPSession(page);
    const { frameTree } = await session.send('Page.getFrameTree');
    const { executionContextId: contextId } = await session.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id });
    const evaluate = async (expression: string): Promise<unknown> => {
        const { result, exceptionDetails } = await session.send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true });
        if (exceptionDetails) throw new Error((exceptionDetails.exception?.description ?? exceptionDetails.text).split('\n', 1)[0]);
        return result.value;
    };
    await evaluate(`${axeSource()};0`);
    const violations = (await evaluate(`axe.run(document, ${JSON.stringify(AXE_OPTIONS)}).then(({ violations }) => violations.map(({ id, nodes }) =>
        ({ rule: id, count: nodes.length, samples: nodes.slice(0, ${ACCESSIBILITY_SAMPLES}).map((n) => n.html.slice(0, 1000)) })))`)) as AccessibilityResult['violations'];
    return { engine: 'axe', violations: violations.map((v) => ({ ...v, samples: v.samples.map(sampleOf) })) };
}
