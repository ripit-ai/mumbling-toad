/** Possible spelling mistakes in a page's text. Made to raise few false alarms rather than to find everything. */
import type { CheerioAPI } from 'cheerio';
import type { SpellingResult, SpellingWord } from '../crawler/types.js';
import { Dictionaries, type Dictionary } from './dictionaries.js';
import { languageTag, SEAM, textBlocks } from './text.js';
import { WEB_WORDS } from './web-words.js';

/** Different words kept per page. */
const MAX_WORDS = 50;
const MIN_LENGTH = 3;
const MAX_LENGTH = 40;
/** With this many different words, a share of unknown ones above MAX_UNKNOWN means another language. */
const LANGUAGE_SAMPLE = 20;
const MAX_UNKNOWN = 0.4;
const MAX_CACHED_SUGGESTIONS = 20_000;

/** Letters with inner apostrophes; hyphens split. */
const WORD = /[\p{L}\p{M}]+(?:'[\p{L}\p{M}]+)*/gu;
/** Part of an address, a file name, a code or a handle, or two pieces joined without a space. */
const NOT_PROSE = new RegExp(`[\\p{N}_@/\\\\=<>{}~^|]|^[("']*#|[\\p{L}\\p{N}][.:][\\p{L}\\p{N}]|[\\p{L}\\p{M}]${SEAM}+[\\p{L}\\p{M}]`, 'u');
/** A colon doesn't count: a name often follows one ("Photo: ..."). */
const SENTENCE_END = /[.!?\u2026]["')\]\u00bb\u201d]*$/;
/** Their full stop doesn't end a sentence; nor does an initial's. */
const ABBREVIATION = /^[("'\u201c]*(?:\p{Lu}|mr|mrs|ms|mx|dr|prof|rev|st|mt|jr|sr|vs|no|inc|ltd|co|corp|dept|e\.g|i\.e|etc|approx|ca|cf)\.$/iu;
const CAPITALISED = /^\p{Lu}[^\p{Lu}]*$/u;

const plain = (text: string) => text.normalize('NFKC').replace(/[\u2019\u02bc\u2018]/g, "'").replace(/[\u00ad\u200b-\u200d]/g, '');
const withoutSeamsAround = (token: string): string => {
    let from = 0;
    let to = token.length;
    while (from < to && token[from] === SEAM) from++;
    while (to > from && token[to - 1] === SEAM) to--;
    return token.slice(from, to);
};
const withoutPossessive = (word: string) => word.replace(/'s$/i, '');

export interface SpellingCheckerOptions {
    /** Where the person puts dictionaries of other languages. */
    dictionaryFolder: string;
    /** Words to accept, in any case; an entry can hold several. */
    ignore?: readonly string[];
    warn?: (message: string) => void;
}

interface Found {
    word: string;
    capitalised: boolean;
    /** Capitalised where a sentence gives no reason for it, so most likely a name. */
    name: boolean;
}

export class SpellingChecker {
    private readonly dictionaries: Dictionaries;
    private readonly ignored: ReadonlySet<string>;
    /** By dictionary and word. */
    private readonly suggestions = new Map<Dictionary, Map<string, string | null>>();

    constructor({ dictionaryFolder, ignore = [], warn = () => {} }: SpellingCheckerOptions) {
        this.dictionaries = new Dictionaries(dictionaryFolder, warn);
        this.ignored = new Set(ignore.flatMap((entry) => plain(entry).toLowerCase().match(WORD) ?? []));
    }

    check($: CheerioAPI, title: string, description: string): SpellingResult {
        const tag = languageTag($('html').attr('lang'));
        const dictionary = this.dictionaries.for(tag);
        if (!dictionary) return { language: tag.split('-')[0]!, total: 0, words: [], skipped: 'no-dictionary' };

        const found = [title, description, ...textBlocks($, tag)].flatMap((block) => [...wordsOf(plain(block))]).filter((f) => dictionary.canRead(f.word));
        const names = new Set(dictionary.capitalisesNouns ? [] : found.filter((f) => f.name).map((f) => withoutPossessive(f.word).toLowerCase()));
        const known = new Map<string, boolean>();
        const counts = new Map<string, number>();
        for (const { word, capitalised, name } of found) {
            if (name && !dictionary.capitalisesNouns) continue;
            const key = capitalised && !dictionary.capitalisesNouns ? word.toLowerCase() : word;
            if (capitalised && names.has(withoutPossessive(key))) continue;
            let ok = known.get(key);
            if (ok === undefined) known.set(key, (ok = this.accepts(dictionary, word)));
            if (!ok) counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        if (known.size >= LANGUAGE_SAMPLE && counts.size > known.size * MAX_UNKNOWN) {
            return { language: dictionary.language, total: 0, words: [], skipped: 'other-language' };
        }
        const words: SpellingWord[] = [];
        for (const [word, count] of counts) {
            if (words.length === MAX_WORDS) break;
            words.push({ word, count, suggestion: this.suggest(dictionary, word) });
        }
        return { language: dictionary.language, total: counts.size, words };
    }

    private accepts(dictionary: Dictionary, word: string): boolean {
        const english = dictionary.language === 'en';
        return [word, withoutPossessive(word)].some((w) => {
            const lower = w.toLowerCase();
            return this.ignored.has(lower) || dictionary.has(w) ||
                // English takes a borrowed word with or without its accents: the dictionaries have one of the two.
                (english && (WEB_WORDS.has(lower) || dictionary.has(w.normalize('NFD').replace(/\p{M}/gu, ''))));
        });
    }

    private suggest(dictionary: Dictionary, word: string): string | null {
        let known = this.suggestions.get(dictionary);
        if (!known || known.size >= MAX_CACHED_SUGGESTIONS) this.suggestions.set(dictionary, (known = new Map()));
        let suggestion = known.get(word);
        if (suggestion === undefined) known.set(word, (suggestion = dictionary.suggest(word)));
        return suggestion;
    }
}

/** The words of a block that could be prose. */
function* wordsOf(block: string): Generator<Found> {
    let sentenceStart = true;
    /** A capitalised word that starts a sentence: what follows tells whether it is a name ("Zofia Kowalski"). */
    let first: string | null = null;
    for (const raw of block.split(/\s+/)) {
        const token = withoutSeamsAround(raw);
        const matches = NOT_PROSE.test(token) ? [] : (token.replaceAll(SEAM, '').match(WORD) ?? []);
        for (const word of matches) {
            const starts = sentenceStart;
            sentenceStart = false;
            const lowercase = word === word.toLowerCase();
            if (first !== null && lowercase) yield { word: first, capitalised: true, name: false };
            first = null;
            if (word.length < MIN_LENGTH || word.length > MAX_LENGTH) continue;
            if (lowercase) yield { word, capitalised: false, name: false };
            else if (!CAPITALISED.test(word)) continue;
            else if (starts) first = word;
            else yield { word, capitalised: true, name: true };
        }
        if (matches.length === 0 && /[\p{L}\p{N}]/u.test(token)) {
            sentenceStart = false;
            first = null;
        }
        const text = token.replaceAll(SEAM, '');
        if (SENTENCE_END.test(text) && !ABBREVIATION.test(text)) {
            sentenceStart = true;
            first = null;
        }
    }
}
