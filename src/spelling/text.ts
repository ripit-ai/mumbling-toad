/** The text of a page that is worth spell checking, block by block. */
import type { CheerioAPI } from 'cheerio';

type AnyNode = Parameters<CheerioAPI['contains']>[0];

/**
 * Stands between two pieces of text that only an inline tag separates: `<b>W</b>elcome` is one word, while
 * `<span>Home</span><span>Shop</span>` is two, and the HTML alone can't tell which.
 */
export const SEAM = '\u2060';

const SKIPPED = new Set([
    'nav', 'footer', 'code', 'pre', 'kbd', 'samp', 'script', 'style', 'noscript', 'template', 'svg', 'math', 'textarea', 'select', 'datalist', 'address', 'iframe', 'object',
]);
const INLINE = new Set([
    'a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'data', 'del', 'dfn', 'em', 'font', 'i', 'ins', 'label', 'mark', 'q', 's', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'tt',
    'u', 'var', 'wbr',
]);

/** A language tag as dictionaries are looked up by: lowercase with hyphens. `en` when there is none or it isn't one. */
export function languageTag(lang: string | undefined): string {
    const tag = (lang ?? '').trim().toLowerCase().replaceAll('_', '-');
    return /^[a-z]{2,3}(-[a-z0-9]{1,8})*$/.test(tag) ? tag : 'en';
}

const primary = (tag: string) => tag.split('-')[0];

/** Loops, not recursion: a page can nest thousands deep. */
export function textBlocks($: CheerioAPI, pageLanguage: string): string[] {
    const blocks: string[] = [];
    let parts: string[] = [];
    const endBlock = () => {
        if (parts.length > 0) blocks.push(parts.join(''));
        parts = [];
    };
    const skipped = (attribs: Record<string, string>, tag: string) =>
        SKIPPED.has(tag) || attribs['translate'] === 'no' || attribs['aria-hidden'] === 'true' || /(^|\s)notranslate(\s|$)/.test(attribs['class'] ?? '') ||
        (attribs['lang'] ? primary(languageTag(attribs['lang'])) !== primary(pageLanguage) : false);

    // An entry is a node to read, or what to do at the end of one.
    const open: (AnyNode | 'block' | 'seam')[] = $('body').first().contents().toArray().reverse();
    while (open.length > 0) {
        const node = open.pop()!;
        if (node === 'block') endBlock();
        else if (node === 'seam') parts.push(SEAM);
        else if (node.type === 'text') parts.push(node.data);
        else if ('attribs' in node) {
            const tag = node.tagName.toLowerCase();
            const edge = INLINE.has(tag) ? 'seam' : 'block';
            if (edge === 'block') endBlock();
            else parts.push(SEAM);
            if (skipped(node.attribs, tag)) continue;
            open.push(edge);
            for (let i = node.children.length - 1; i >= 0; i--) open.push(node.children[i]!);
        }
    }
    endBlock();
    return blocks;
}
