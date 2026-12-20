/** The Hunspell dictionaries: English comes with the program, other languages from files the person adds. */
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import nspell from 'nspell';

export interface Dictionary {
    /** The primary language code: `en`, `de`. */
    language: string;
    /** Whether the language capitalises more than names, so that a capital doesn't mark one. */
    capitalisesNouns: boolean;
    has(word: string): boolean;
    /** The most likely correction among the words one edit away, or null. */
    suggest(word: string): string | null;
}

const CAPITALISED_NOUNS = new Set(['de', 'lb']);
const AMERICAN = /^en-(us|ph|pr)$/;
/** No region, or one that mixes both spellings. */
const ANY_ENGLISH = /^en(-ca)?$/;
const LETTERS = 'esianrtolcdugmphbyfvkwzxjq';

type Speller = ReturnType<typeof nspell>;

function dictionaryOf(language: string, spellers: Speller[], letters: string): Dictionary {
    const has = (word: string) => spellers.some((s) => s.correct(word));
    /** Dictionaries mark the words that are correct but should not be offered, such as vulgar ones. */
    const offered = (word: string) => spellers.some((s) => {
        const flag = s.flags['NOSUGGEST'];
        return s.correct(word) && !(flag && s.data[word]?.includes(flag));
    });
    return {
        language,
        capitalisesNouns: CAPITALISED_NOUNS.has(language),
        has,
        suggest: (word) => {
            for (const candidate of oneEditAway(word, letters)) if (candidate.length > 1 && offered(candidate)) return candidate;
            return null;
        },
    };
}

/** Likeliest typing mistakes first: swapped letters, a missing one, an extra one, a wrong one. */
function* oneEditAway(word: string, letters: string): Generator<string> {
    const at = (i: number) => word.slice(0, i);
    for (let i = 0; i < word.length - 1; i++) if (word[i] !== word[i + 1]) yield at(i) + word[i + 1] + word[i] + word.slice(i + 2);
    for (let i = 1; i <= word.length; i++) for (const c of letters) yield at(i) + c + word.slice(i);
    for (const c of letters) yield c + word;
    for (let i = 0; i < word.length; i++) yield at(i) + word.slice(i + 1);
    for (let i = 0; i < word.length; i++) for (const c of letters) if (c !== word[i]) yield at(i) + c + word.slice(i + 1);
}

/** Dictionary files name their own encoding; TextDecoder throws on one it doesn't know. */
function readFiles(aff: string, dic: string): { aff: string; dic: string } {
    const affBytes = readFileSync(aff);
    const set = /^SET\s+(\S+)/m.exec(affBytes.toString('latin1'))?.[1] ?? 'UTF-8';
    const decoder = new TextDecoder(set.replace(/^ISO8859/i, 'ISO-8859').replace(/^microsoft-cp/i, 'windows-'));
    return { aff: decoder.decode(affBytes), dic: decoder.decode(readFileSync(dic)) };
}

const lettersOf = (aff: string): string => {
    const listed = /^TRY\s+(\S+)/m.exec(aff)?.[1]?.toLowerCase() ?? '';
    return [...new Set([...listed, ...LETTERS])].filter((c) => /\p{L}/u.test(c)).join('');
};

/** Loads each dictionary when a page first needs it. */
export class Dictionaries {
    private readonly loaded = new Map<string, Dictionary | null>();
    private readonly english = new Map<string, Speller>();
    /** Languages already warned about. */
    private readonly warned = new Set<string>();

    constructor(private readonly folder: string, private readonly warn: (message: string) => void) {}

    /** The dictionary for a page's `lang` value, or null (after one warning per language) when there is none. */
    for(tag: string): Dictionary | null {
        let dictionary = this.loaded.get(tag);
        if (dictionary === undefined) this.loaded.set(tag, (dictionary = this.load(tag)));
        return dictionary;
    }

    private load(tag: string): Dictionary | null {
        const language = tag.split('-')[0]!;
        if (language === 'en') {
            const packages = ANY_ENGLISH.test(tag) ? ['dictionary-en', 'dictionary-en-gb'] : AMERICAN.test(tag) ? ['dictionary-en'] : ['dictionary-en-gb'];
            return dictionaryOf('en', packages.map((p) => this.bundled(p)), LETTERS);
        }
        const name = this.fileFor(tag, language);
        if (!name) return this.missing(language, `no ${language} dictionary: to check these pages, add ${join(this.folder, `${language}.aff`)} and ${join(this.folder, `${language}.dic`)}`);
        try {
            const files = readFiles(join(this.folder, `${name}.aff`), join(this.folder, `${name}.dic`));
            return dictionaryOf(language, [nspell(files)], lettersOf(files.aff));
        } catch (err) {
            return this.missing(language, `the ${language} dictionary ${join(this.folder, `${name}.aff`)} can't be used: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    private bundled(name: string): Speller {
        let speller = this.english.get(name);
        if (!speller) {
            const folder = dirname(createRequire(import.meta.url).resolve(name));
            this.english.set(name, (speller = nspell(readFiles(join(folder, 'index.aff'), join(folder, 'index.dic')))));
        }
        return speller;
    }

    /** The added files' name for a language tag: that region's, the language's own, or another region's. Only names in the folder are ever used. */
    private fileFor(tag: string, language: string): string | null {
        let names: string[];
        try {
            names = readdirSync(this.folder).filter((f) => /\.dic$/i.test(f)).map((f) => f.slice(0, -4)).sort();
        } catch {
            return null;
        }
        const tagOf = (name: string) => name.toLowerCase().replaceAll('_', '-');
        return names.find((n) => tagOf(n) === tag) ?? names.find((n) => tagOf(n) === language) ?? names.find((n) => tagOf(n).startsWith(`${language}-`)) ?? null;
    }

    private missing(language: string, message: string): null {
        if (!this.warned.has(language)) this.warn(`Spelling: ${message}`);
        this.warned.add(language);
        return null;
    }
}
