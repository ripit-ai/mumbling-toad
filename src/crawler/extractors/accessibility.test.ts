import { load } from 'cheerio/slim';
import { describe, expect, it } from 'vitest';
import { accessibilityExtractor, STATIC_RULES } from './accessibility.js';

const run = (html: string) => accessibilityExtractor.extract({ $: load(html), response: new Response(''), url: 'https://e.com/', finalUrl: 'https://e.com/' }).accessibility;
/** The rules a body breaks, in a page whose <html> is fine. */
const broken = (body: string) => run(`<html lang="en"><body>${body}</body></html>`).violations.map((v) => `${v.rule} ${v.count}`);

describe('accessibilityExtractor', () => {
    it.each([
        ['<html><body></body></html>', 1], ['<html lang=" "><body></body></html>', 1], ['<p>no html element</p>', 1],
        ['<html lang="en"><body></body></html>', 0],
    ])('html-has-lang: %s', (html, count) => {
        expect(run(html).violations.filter((v) => v.rule === 'html-has-lang')).toHaveLength(count);
    });

    it.each([
        '<a href="/x"></a>', '<a href="/x"> &nbsp; </a>', '<a href="/x"><svg><path/></svg></a>', '<a href="/x"><img src="a.png" alt=""></a>',
        '<a href="/x"><img src="a.png"></a>', '<a href="/x"><i class="icon" aria-hidden="true">x</i></a>', '<a href="/x" aria-labelledby="nothing"></a>',
        '<a href="/x"><style>.a{}</style><script>1</script></a>',
    ])('link-name fails: %s', (html) => expect(broken(html)).toEqual(['link-name 1']));

    it.each([
        '<a href="/x">Text</a>', '<a href="/x" aria-label="Home"></a>', '<a href="/x" title="Home"></a>', '<a href="/x"><img alt="Home"></a>',
        '<a href="/x"><svg><title>Home</title></svg></a>', '<a href="/x"><span aria-label="Home"></span></a>', '<a href="/x" aria-labelledby="t"></a><b id="t">Home</b>',
        // Not a link, not shown, or not exposed.
        '<a name="top"></a>', '<a href="/x" hidden></a>', '<div aria-hidden="true"><a href="/x"></a></div>', '<div style="color:red; DISPLAY : none"><a href="/x"></a></div>',
        '<a href="/x" role="presentation"></a>', '<template><a href="/x"></a></template>', '<noscript><a href="/x"></a></noscript>',
    ])('link-name passes: %s', (html) => expect(broken(html)).toEqual([]));

    it('button-name', () => {
        expect(broken('<button></button><button><svg></svg></button><button>Go</button><button aria-label="Close"></button>')).toEqual(['button-name 2']);
    });

    it.each([
        '<input>', '<input type="email">', '<input type="checkbox">', '<textarea></textarea>', '<input id="a"><label for="b">Name</label>', '<label><input></label>',
    ])('label fails: %s', (html) => expect(broken(html)).toEqual(['label 1']));

    it.each([
        '<input type="hidden">', '<input type="submit">', '<input type="button">', '<input type="image" src="a.png">', '<input type="RESET">',
        '<input id="a"><label for="a">Name</label>', '<label>Name <input></label>', '<input aria-label="Name">', '<input title="Name">', '<input placeholder="Name">',
        '<textarea id=\'a"]\'></textarea><label for=\'a"]\'>Odd id</label>',
    ])('label passes: %s', (html) => expect(broken(html)).toEqual([]));

    it('select-name', () => {
        expect(broken('<select><option>One</option></select><label>Pick <select><option>One</option></select></label>')).toEqual(['select-name 1']);
        // The options are not a name.
        expect(broken('<label><select><option>One</option></select></label>')).toEqual(['select-name 1']);
    });

    it('counts every element and keeps three short samples', () => {
        const { engine, violations } = run(`<html lang="en">${'<a href="/x"  class="i">\n</a>'.repeat(5)}<button data-x="${'y'.repeat(500)}"></button></html>`);
        expect(engine).toBe('html');
        expect(violations[0]).toEqual({ rule: 'link-name', count: 5, samples: Array(3).fill('<a href="/x" class="i"> </a>') });
        expect(violations[1]!.samples[0]).toHaveLength(150);
        expect(STATIC_RULES).toEqual(['html-has-lang', 'link-name', 'button-name', 'label', 'select-name']);
    });

    // Each of these took time quadratic in the page's size when every element looked through its surroundings anew.
    it.each([
        ['links under deep ancestors', `${'<div>'.repeat(200)}${'<a href="/x"></a>'.repeat(20_000)}`, ['link-name 20000']],
        ['fields in one label', `<label>${'<i></i><input>'.repeat(20_000)}</label>`, ['label 20000']],
        ['links in links', '<a href="/x">'.repeat(3000), ['link-name 3000']],
        ['references to one element', `<b id="t">${'<i></i>'.repeat(20_000)}</b>${'<input aria-labelledby="t">'.repeat(20_000)}`, ['label 20000']],
    ])('gets through %s', (_name, body, expected) => expect(broken(body)).toEqual(expected), 3000);
});
