import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'cheerio';
import { describe, expect, it } from 'vitest';
import { tmpDir } from '../storage/test-helpers.js';
import { SpellingChecker } from './checker.js';
import { Dictionaries } from './dictionaries.js';

const none = join(tmpDir(), 'none');
const english = new SpellingChecker({ dictionaryFolder: none });
const page = (body: string, lang = 'en') => `<html${lang ? ` lang="${lang}"` : ''}><body>${body}</body></html>`;
const check = (html: string, checker = english, title = '', description = '') => checker.check(load(html), title, description);
const words = (body: string, lang?: string) => check(page(body, lang)).words.map((w) => w.word);

describe('SpellingChecker', () => {
    it('reports unknown words with a suggestion and how often they occur', () => {
        expect(check(page('<p>We recieve mail. You recieve teh mail, definately.</p>'))).toEqual({
            language: 'en', total: 3,
            words: [
                { word: 'recieve', count: 2, suggestion: 'receive' },
                { word: 'teh', count: 1, suggestion: 'the' },
                { word: 'definately', count: 1, suggestion: 'definitely' },
            ],
        });
    });

    it('checks the title and the meta description', () => {
        expect(check(page('<p>Fine.</p>'), english, 'Welcom to our shop', 'The best prodcuts here').words.map((w) => w.word)).toEqual(['welcom', 'prodcuts']);
    });

    it('keeps words of neighbouring blocks apart and words split by inline tags together', () => {
        expect(words('<ul><li>green</li><li>apples</li></ul><p>gr<b>een</b> app&shy;les one<br>two</p>')).toEqual([]);
    });

    it('accepts contractions, possessives, plurals, hyphenated words and common web words', () => {
        expect(words("<p>Don't worry, the company’s well-known ecommerce signup isn’t a dropdown; customers' emails, websites and blogs work online.</p>")).toEqual([]);
        expect(words('<p>the décor of a naïve café</p>')).toEqual([]);
        expect(words('<p>a well-knwon brand</p>')).toEqual(['knwon']);
    });

    it('skips names, acronyms, codes, addresses and file names', () => {
        expect(words('<p>We met Kowalski in Zzyx with an iPhone, NASDQ, abc123xyz, x_yzzy, joe@exmple.com, www.exmpl.com/foobr, exmpl.com, readmee.txt, #hashtgg and @usrname.</p>')).toEqual([]);
    });

    it('checks a capitalised word that starts a sentence or a block, unless the page uses it as a name', () => {
        expect(words('<h2>Recieve our mail</h2><p>All good. Definately good.</p>')).toEqual(['recieve', 'definately']);
        expect(words('<p>Kowalski bakes. Bread by Kowalski.</p>')).toEqual([]);
        expect(words('<h3>Zofia Kowalski</h3><li>Kowalski</li>')).toEqual([]);
        // Title case: the later words may be names.
        expect(words('<h2>Our Recieve Mail</h2>')).toEqual([]);
    });

    it('leaves out navigation, code, untranslatable text and parts in another language', () => {
        expect(words(`<nav>navv</nav><footer>foterr</footer><pre>prre</pre><p>Run <code>instal foo</code> now</p><script>scrpt</script>
            <span translate="no">qwrt</span><span class="notranslate">qwrt</span><blockquote lang="fr">bonjour tout le monde</blockquote><p lang="en-GB">colour mistke</p>`)).toEqual(['mistke']);
    });

    it('follows the page’s English: American, British, or either when it doesn’t say', () => {
        expect(words('<p>the colour and the color</p>', 'en-US')).toEqual(['colour']);
        expect(words('<p>the colour and the color</p>', 'en-GB')).toEqual(['color']);
        expect(words('<p>the colour and the color</p>', 'en-AU')).toEqual(['color']);
        for (const lang of ['en', 'en-CA', '']) expect(words('<p>the colour and the color</p>', lang)).toEqual([]);
    });

    it('accepts both British endings, and typographic ligatures', () => {
        expect(words('<p>we organize and organise, recognizing the optimization of our o\ufb03ce</p>', 'en-GB')).toEqual([]);
        expect(words('<p>we orgnaize</p>', 'en-GB')).toEqual(['orgnaize']);
    });

    it('takes a capitalised word after a title, an initial, a colon or a line break for a name', () => {
        for (const text of ['Dr. Kowalski said', 'Prof. Nowakowski said', 'J. Wojcik agreed', 'Photo: Kowalski takes it', 'Welcome to the<br>Kowalski bakery',
            'Call <img src="x"> Nowakowski today', 'Ask <my-link>Wojcik today</my-link>']) expect(words(`<p>${text}</p>`), text).toEqual([]);
    });

    it('skips words in another script, and links to the page in another language', () => {
        expect(words('<header>\u65e5\u672c\u8a9e \ud55c\uad6d\uc5b4 \u0627\u0644\u0639\u0631\u0628\u064a\u0629 \u0e44\u0e17\u0e22 <a hreflang="es" href="/es">espa\u00f1ol</a></header><p>\u043f\u0440\u0438\u0432\u0435\u0442 mistke</p>')).toEqual(['mistke']);
    });

    it('treats object property names as words like any other', () => {
        expect(words('<p>the constructor of hasownproperty</p>')).toEqual(['hasownproperty']);
    });

    it('ignores the listed words in any case, and each word of an entry', () => {
        const checker = new SpellingChecker({ dictionaryFolder: none, ignore: ['frobnicator', 'Acmee Widgettes', "o'zzle"] });
        expect(check(page("<p>Frobnicator sells acmee things and widgettes, frobnicator's best o’zzle, and tyops.</p>"), checker).words.map((w) => w.word)).toEqual(['tyops']);
    });

    it('takes a page full of unknown words to be in another language', () => {
        const french = 'Nous vendons des chaussures pour toute la famille depuis plus de trente ans, avec une livraison gratuite dans le monde entier et des retours faciles pendant soixante jours.';
        expect(check(page(`<p>${french}</p>`))).toEqual({ language: 'en', total: 0, words: [], skipped: 'other-language' });
        // A short page with a few mistakes isn't one.
        expect(words('<p>teh prodcut</p>')).toEqual(['teh', 'prodcut']);
    });

    it('keeps at most 50 words a page and counts them all', () => {
        const typos = Array.from({ length: 60 }, (_, i) => `zq${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}x`);
        const result = check(page(`<p>${'the quick brown fox jumps over a lazy dog while many other animals look and wonder what will happen next here today because nobody told them about our plan for this long sentence which needs enough different common words to keep the share of unknown ones low '.repeat(1)} and also table chair window door house garden street city river mountain forest ocean island bridge road train plane boat car bicycle kitchen bedroom bathroom floor ceiling wall roof paper pencil book page letter number question answer teacher student school lesson music song dance theatre film picture camera phone computer ${typos.join(' ')}</p>`));
        expect(result.total).toBe(60);
        expect(result.words).toHaveLength(50);
    });

    it('uses a dictionary the person added for another language, whatever its encoding', () => {
        const folder = tmpDir();
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, 'de_DE.aff'), 'SET ISO8859-1\nTRY esianrtolcdugmphbyfvkwäüöß\n');
        writeFileSync(join(folder, 'de_DE.dic'), Buffer.from('5\nwir\nverkaufen\nschöne\nSchuhe\nhier\n', 'latin1'));
        const checker = new SpellingChecker({ dictionaryFolder: folder });
        // German nouns are capitalised, so a capital is no sign of a name.
        expect(check(page('<p>Wir verkaufen hier schöne Schuhe und schöen Schuhee.</p>', 'de-AT'), checker)).toMatchObject({
            language: 'de', words: [{ word: 'und' }, { word: 'schöen', suggestion: 'schöne' }, { word: 'Schuhee', suggestion: 'Schuhe' }],
        });
    });

    it('checks a language in its own script', () => {
        const folder = tmpDir();
        writeFileSync(join(folder, 'ru.aff'), 'SET UTF-8\n');
        writeFileSync(join(folder, 'ru.dic'), '2\n\u043f\u0440\u0438\u0432\u0435\u0442\n\u043c\u0438\u0440\n');
        const checker = new SpellingChecker({ dictionaryFolder: folder });
        expect(check(page('<p>\u043f\u0440\u0438\u0432\u0435\u0442 \u043c\u0438\u0440\u0440 shop</p>', 'ru'), checker).words.map((w) => w.word)).toEqual(['\u043c\u0438\u0440\u0440']);
    });

    it('accepts words a dictionary lists again as parts of compounds', () => {
        for (const [flags, own, part] of [['', 'D', 'So'], ['FLAG long\n', 'DD', 'SSoo'], ['FLAG num\n', '1', '7,9']]) {
            const folder = tmpDir();
            const compound = flags === '' ? 'o' : flags!.includes('long') ? 'oo' : '9';
            writeFileSync(join(folder, 'de.aff'), `SET UTF-8\n${flags}ONLYINCOMPOUND ${compound}\n`);
            writeFileSync(join(folder, 'de.dic'), `3\ngehen/${own}\ngehen/${part}\nwir\n`);
            expect(check(page('<p>wir gehen</p>', 'de'), new SpellingChecker({ dictionaryFolder: folder })).words).toEqual([]);
        }
    });

    it('says once when a language has no dictionary or one that can’t be read', () => {
        const folder = tmpDir();
        writeFileSync(join(folder, 'it.aff'), 'SET KLINGON\n');
        writeFileSync(join(folder, 'it.dic'), '1\nciao\n');
        const warnings: string[] = [];
        const checker = new SpellingChecker({ dictionaryFolder: folder, warn: (m) => warnings.push(m) });
        for (let i = 0; i < 2; i++) {
            expect(check(page('<p>bonjour</p>', 'fr-CA'), checker)).toEqual({ language: 'fr', total: 0, words: [], skipped: 'no-dictionary' });
            expect(check(page('<p>ciao</p>', 'it'), checker)).toMatchObject({ skipped: 'no-dictionary' });
        }
        expect(warnings).toHaveLength(2);
        expect(warnings[0]).toContain(join(folder, 'fr.dic'));
        expect(warnings[1]).toMatch(/it\.aff|it dictionary/i);
    });

    it('loads an added dictionary once, whatever regions pages name', () => {
        const folder = tmpDir();
        writeFileSync(join(folder, 'de.aff'), 'SET UTF-8\n');
        writeFileSync(join(folder, 'de.dic'), '1\nhallo\n');
        const dictionaries = new Dictionaries(folder, () => {});
        const first = dictionaries.for('de');
        expect(first).not.toBeNull();
        for (let i = 0; i < 50; i++) expect(dictionaries.for(`de-x${i}`)).toBe(first);
        expect(dictionaries.for('en-x1')).toBe(dictionaries.for('en-gb'));
    });

    it('never looks outside the folder, whatever a page calls its language', () => {
        const warnings: string[] = [];
        const checker = new SpellingChecker({ dictionaryFolder: none, warn: (m) => warnings.push(m) });
        expect(check(page('<p>hello</p>', '../../etc/x'), checker).language).toBe('en');
        expect(warnings).toEqual([]);
    });

    it('handles very deep and very long pages', () => {
        const deep = load(page('<p>x</p>'));
        let el: ReturnType<typeof deep> = deep('body');
        for (let i = 0; i < 20_000; i++) { const d = deep('<div></div>'); el.append(d); el = d; }
        el.text('a mistke');
        expect(english.check(deep, '', '').words.map((w) => w.word)).toEqual(['mistke']);
        expect(words(`<p>${'a'.repeat(2_000_000)} ${"b'".repeat(500_000)} ${'a.'.repeat(500_000)}</p>`)).toEqual([]);
        // Runs of tags or of the character that stands for one, each followed by a letter.
        expect(words(`<p>a${'<i></i>'.repeat(300_000)}b</p>`)).toEqual([]);
        expect(words(`<p>a${'\u2060'.repeat(2_000_000)}b ${'a\u2060.'.repeat(300_000)}</p>`)).toEqual([]);
    }, 20_000);
});
